import { DriftCorrector } from './playbackDriftCorrector'

/**
 * How the video's media time relates to the audio's.
 * - `same`: both start at 0 of the same file.
 * - `same-after-start`: same origin, but the browser may join the playlist at its newest part, so
 *   the audio is moved to the video's position before it first plays (recorded HLS).
 * - `offset`: each starts at the first playlist it loaded; `getAudioOffset` matches them, and the
 *   audio is moved to the video's position before it first plays (live HLS).
 */
export type CompanionTimeline = 'same' | 'same-after-start' | 'offset'

export interface CompanionAudioInput {
  video: HTMLVideoElement
  audio: HTMLAudioElement
  timeline: CompanionTimeline
  /**
   * With the `offset` timeline: seconds to add to a time of the video to get the time of the
   * audio. Null while unknown, 'unsupported' when it cannot be known.
   */
  getAudioOffset?: () => number | 'unsupported' | null
  /** The browser refused to play sound without a user gesture; both elements are paused. */
  onPlayRejected: () => void
  /**
   * The audio cannot be used for this media URL, or (`timeline`) its time cannot be matched to the
   * video's; the video has to carry the sound itself.
   */
  onUnavailable: (reason?: 'timeline') => void
}

const TICK_MS = 250
/** How long after returning to the foreground iOS may resume the interrupted video by itself. */
const FOREGROUND_GRACE_MS = 1000
/** How long a playing audio may go without a time that matches the video's. */
const TIMELINE_TIMEOUT_MS = 5000

function isInPictureInPicture(video: HTMLVideoElement): boolean {
  return (
    (video as HTMLVideoElement & { webkitPresentationMode?: string }).webkitPresentationMode ===
      'picture-in-picture' || document.pictureInPictureElement === video
  )
}

/**
 * Plays the sound of a recorded or live HLS stream in an `<audio>` element, with the muted `<video>`
 * following it. iOS
 * suspends every `<video>` in the background, muted or not, but lets an `<audio>` element play on.
 * All times taken and returned are in the video's media time.
 */
export class CompanionAudio {
  readonly audio: HTMLAudioElement
  /** Takes the user's mute and volume. */
  readonly sound: Pick<HTMLMediaElement, 'muted' | 'volume'>
  private readonly input: CompanionAudioInput
  private readonly timerId: ReturnType<typeof setInterval>
  private readonly abortController = new AbortController()
  private rate: number
  /** The speed last written to the video, to tell a drift correction from the app's own change. */
  private commandedRate: number
  private readonly corrector: DriftCorrector
  /** True until a play() call settles, during which the video's own `play` event is expected. */
  private isStarting = false
  private needsStartAlignment: boolean
  private pendingSeekTime: number | null = null
  private lastForegroundAt = -Infinity
  private isDetached = false
  /** When the playing audio began to lack a time that matches the video's. */
  private offsetUnknownSince: number | null = null
  private isTimelineLost = false

  constructor(input: CompanionAudioInput) {
    const { video, audio, timeline } = input
    this.input = input
    this.audio = audio
    this.sound = audio
    this.needsStartAlignment = timeline !== 'same'
    this.rate = video.playbackRate
    this.commandedRate = this.rate
    this.corrector = new DriftCorrector({
      setSpeed: (factor) => {
        this.setVideoRate(this.rate * factor)
      },
      seekVideo: (aheadSeconds) => {
        video.currentTime = this.currentTime + (audio.paused ? 0 : aheadSeconds * this.rate)
      },
      pauseVideo: () => {
        video.pause()
      },
      resumeVideo: () => {
        if (!audio.paused && this.isVideoShown()) {
          this.playVideo()
        }
      },
    })
    audio.muted = video.muted
    video.muted = true

    const { signal } = this.abortController
    video.addEventListener('play', this.handleVideoPlay, { signal })
    video.addEventListener('ratechange', this.handleVideoRateChange, { signal })
    audio.addEventListener('play', this.handleAudioPlay, { signal })
    audio.addEventListener('pause', this.handleAudioPause, { signal })
    audio.addEventListener('loadedmetadata', this.applyPendingPosition, { signal })
    audio.addEventListener(
      'error',
      () => {
        input.onUnavailable()
      },
      { signal },
    )
    document.addEventListener('visibilitychange', this.handleVisibilityChange, { signal })
    this.timerId = setInterval(this.tick, TICK_MS)
  }

  detach(): void {
    if (this.isDetached) {
      return
    }
    this.isDetached = true
    clearInterval(this.timerId)
    this.abortController.abort()
    this.corrector.interrupt()
    this.audio.pause()
    this.input.video.muted = this.audio.muted
    this.setVideoRate(this.rate)
  }

  /** Starts over with a new source of the audio, moved to the video's position. */
  restart(): void {
    const wasPlaying = !this.audio.paused
    this.corrector.reset()
    this.needsStartAlignment = this.input.timeline !== 'same'
    this.pendingSeekTime = null
    this.offsetUnknownSince = null
    if (wasPlaying) {
      void this.play().catch(() => undefined)
    }
  }

  get playbackRate(): number {
    return this.rate
  }

  get currentTime(): number {
    if (this.pendingSeekTime !== null) {
      return this.pendingSeekTime
    }
    const offset = this.readOffset()

    return this.needsStartAlignment || offset === null
      ? this.input.video.currentTime
      : this.audio.currentTime - offset
  }

  play(): Promise<void> {
    this.applyPendingPosition()
    this.isStarting = true
    // Both calls have to stay synchronous: iOS only accepts them inside the user's gesture.
    const started = this.audio.play()
    if (this.isVideoShown()) {
      this.playVideo()
    }

    return started
      .finally(() => {
        this.isStarting = false
      })
      .catch((error: unknown) => {
        // AbortError only means that a pause or a new source came first.
        if (!this.isDetached && (error as Error | undefined)?.name !== 'AbortError') {
          this.input.video.pause()
          this.input.onPlayRejected()
        }
        throw error
      })
  }

  pause(): void {
    this.audio.pause()
    this.input.video.pause()
  }

  seek(time: number): void {
    this.corrector.reset()
    this.input.video.currentTime = time
    this.needsStartAlignment = false
    this.pendingSeekTime = time
    this.applyPendingPosition()
  }

  setPlaybackRate(rate: number): void {
    this.rate = rate
    this.corrector.reset()
    this.audio.playbackRate = rate
    this.setVideoRate(rate)
  }

  /** Seconds to add to a time of the video to get the time of the audio, null while unknown. */
  private readOffset(): number | null {
    if (this.input.timeline !== 'offset') {
      return 0
    }
    const offset = this.input.getAudioOffset?.() ?? null

    return typeof offset === 'number' ? offset : null
  }

  private readonly applyPendingPosition = () => {
    const { video } = this.input
    const offset = this.readOffset()
    if (this.audio.readyState < HTMLMediaElement.HAVE_METADATA || offset === null) {
      return
    }
    if (this.needsStartAlignment) {
      if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.seeking) {
        return
      }
      this.needsStartAlignment = false
      this.audio.currentTime = video.currentTime + offset
      return
    }
    if (this.pendingSeekTime === null) {
      return
    }
    this.audio.currentTime = Math.max(0, this.pendingSeekTime + offset)
    this.pendingSeekTime = null
  }

  /** Gives the audio up when its time cannot be matched to the video's (requirements.md 6.6). */
  private watchTimeline(): void {
    if (this.input.timeline !== 'offset' || this.isTimelineLost) {
      return
    }
    const offset = this.input.getAudioOffset?.() ?? null
    const now = performance.now()
    if (offset === null && !this.audio.paused) {
      this.offsetUnknownSince ??= now
    } else if (offset !== null) {
      this.offsetUnknownSince = null
    }
    if (
      offset === 'unsupported' ||
      (this.offsetUnknownSince !== null && now - this.offsetUnknownSince >= TIMELINE_TIMEOUT_MS)
    ) {
      this.isTimelineLost = true
      this.input.onUnavailable('timeline')
    }
  }

  private isVideoShown(): boolean {
    return !document.hidden || isInPictureInPicture(this.input.video)
  }

  private playVideo(): void {
    void this.input.video.play().catch((error: unknown) => {
      if ((error as Error | undefined)?.name !== 'AbortError') {
        console.warn('video.play() failed', error)
      }
    })
  }

  private setVideoRate(rate: number): void {
    const { video } = this.input
    this.commandedRate = rate
    if (video.playbackRate !== rate) {
      video.playbackRate = rate
    }
  }

  private readonly handleVideoPlay = () => {
    if (this.isStarting || !this.audio.paused) {
      return
    }
    if (performance.now() - this.lastForegroundAt < FOREGROUND_GRACE_MS) {
      this.input.video.pause()
      return
    }
    void this.play().catch(() => undefined)
  }

  private readonly handleVideoRateChange = () => {
    const { playbackRate } = this.input.video
    if (playbackRate !== this.commandedRate) {
      this.setPlaybackRate(playbackRate)
    }
  }

  private readonly handleAudioPlay = () => {
    this.corrector.interrupt()
    if (this.isVideoShown()) {
      this.playVideo()
    }
  }

  private readonly handleAudioPause = () => {
    this.corrector.interrupt()
    this.input.video.pause()
  }

  private readonly handleVisibilityChange = () => {
    const { video } = this.input
    if (!this.isVideoShown()) {
      this.corrector.interrupt()
      video.pause()
      return
    }
    if (document.hidden) {
      return
    }
    this.lastForegroundAt = performance.now()
    this.applyPendingPosition()
    this.corrector.reset()
    if (!this.needsStartAlignment) {
      this.corrector.seek()
    }
    if (!this.audio.paused) {
      this.playVideo()
    }
  }

  private readonly tick = () => {
    const { audio } = this
    const { video } = this.input
    this.watchTimeline()
    if (this.isTimelineLost) {
      return
    }
    this.applyPendingPosition()
    if (audio.paused || !this.isVideoShown()) {
      return
    }
    if (audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
      this.corrector.interrupt()
      video.pause()
      return
    }
    if (video.paused && !video.ended && !this.corrector.isHolding) {
      this.playVideo()
    }
    const isPositionKnown =
      !this.needsStartAlignment && this.pendingSeekTime === null && this.readOffset() !== null
    if (isPositionKnown && !audio.seeking && !video.seeking && !video.ended) {
      this.corrector.update((this.currentTime - video.currentTime) / this.rate)
    }
  }
}
