/**
 * How the video's media time relates to the audio's.
 * - `same`: both start at 0 of the same file.
 * - `same-after-start`: same origin, but the browser may join the playlist at its newest part, so
 *   the audio is moved to the video's position before it first plays (recorded HLS).
 * - `program-date-time`: each player's time starts at the first playlist it loaded, so they are
 *   matched through EXT-X-PROGRAM-DATE-TIME (live HLS).
 */
export type CompanionTimeline = 'same' | 'same-after-start' | 'program-date-time'

/** The members of an hls.js player the time mapping is read from. */
export interface HlsTimelineSource {
  readonly latestLevelDetails: {
    fragments: readonly { start: number; duration: number; programDateTime: number | null }[]
  } | null
}

export interface CompanionAudioInput {
  video: HTMLVideoElement
  audio: HTMLAudioElement
  timeline: CompanionTimeline
  getHls: () => HlsTimelineSource | null
  /** The browser refused to play sound without a user gesture; both elements are paused. */
  onPlayRejected: () => void
  /** The audio cannot be used for this media URL; the video has to carry the sound itself. */
  onUnavailable: () => void
}

const TICK_MS = 250
const DRIFT_START_SECONDS = 0.08
const DRIFT_STOP_SECONDS = 0.03
const DRIFT_FAST_SECONDS = 0.3
const DRIFT_SEEK_SECONDS = 1
const SEEK_INTERVAL_MS = 3000
const SLOW_CORRECTION = 0.04
const FAST_CORRECTION = 0.08
/** How long after returning to the foreground iOS may resume the interrupted video by itself. */
const FOREGROUND_GRACE_MS = 1000

/**
 * The wall clock time (ms) of media time 0 in an hls.js player, null while no playlist is loaded,
 * or 'unsupported' when the playlist carries no dates.
 */
export function resolveHlsJsStartDate(
  hls: HlsTimelineSource | null,
  mediaTime: number,
): number | 'unsupported' | null {
  const fragments = hls?.latestLevelDetails?.fragments
  if (fragments === undefined || fragments.length === 0) {
    return null
  }
  const dated = fragments.filter((fragment) => fragment.programDateTime !== null)
  const fragment =
    dated.find(({ start, duration }) => mediaTime >= start && mediaTime < start + duration) ??
    dated.at(-1)

  return fragment === undefined
    ? 'unsupported'
    : (fragment.programDateTime as number) - fragment.start * 1000
}

function readStartDate(audio: HTMLAudioElement): number | null {
  // WebKit only; absent from the DOM typings.
  const date = (audio as HTMLAudioElement & { getStartDate?: () => Date }).getStartDate?.()
  const time = date?.getTime() ?? NaN

  return Number.isFinite(time) ? time : null
}

function isInPictureInPicture(video: HTMLVideoElement): boolean {
  return (
    (video as HTMLVideoElement & { webkitPresentationMode?: string }).webkitPresentationMode ===
      'picture-in-picture' || document.pictureInPictureElement === video
  )
}

/**
 * Plays the sound of a video in an `<audio>` element, with the muted `<video>` following it. iOS
 * suspends every `<video>` in the background, muted or not, but lets an `<audio>` element play on.
 * All times taken and returned are in the video's media time.
 */
export class CompanionAudio {
  readonly audio: HTMLAudioElement
  private readonly input: CompanionAudioInput
  private readonly timerId: ReturnType<typeof setInterval>
  private readonly abortController = new AbortController()
  private rate: number
  /** The speed last written to the video, to tell a drift correction from the app's own change. */
  private commandedRate: number
  private isCorrecting = false
  /** True until a play() call settles, during which the video's own `play` event is expected. */
  private isStarting = false
  private needsStartAlignment: boolean
  private pendingSeekTime: number | null = null
  private lastVideoSeekAt = -Infinity
  private lastForegroundAt = -Infinity
  private isDetached = false

  constructor(input: CompanionAudioInput) {
    const { video, audio, timeline } = input
    this.input = input
    this.audio = audio
    this.needsStartAlignment = timeline === 'same-after-start'
    this.rate = video.playbackRate
    this.commandedRate = this.rate
    audio.muted = video.muted
    video.muted = true

    const { signal } = this.abortController
    video.addEventListener('play', this.handleVideoPlay, { signal })
    video.addEventListener('ratechange', this.handleVideoRateChange, { signal })
    audio.addEventListener('play', this.handleAudioPlay, { signal })
    audio.addEventListener('pause', this.handleAudioPause, { signal })
    audio.addEventListener('loadedmetadata', this.applyPendingPosition, { signal })
    audio.addEventListener('error', input.onUnavailable, { signal })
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
    this.audio.pause()
    this.input.video.muted = this.audio.muted
    this.setVideoRate(this.rate)
  }

  get playbackRate(): number {
    return this.rate
  }

  get currentTime(): number {
    if (this.pendingSeekTime !== null) {
      return this.pendingSeekTime
    }
    const offset = this.resolveOffset()

    return offset === null || this.needsStartAlignment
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
    this.input.video.currentTime = time
    this.lastVideoSeekAt = performance.now()
    this.needsStartAlignment = false
    this.pendingSeekTime = time
    this.applyPendingPosition()
  }

  setPlaybackRate(rate: number): void {
    this.rate = rate
    this.isCorrecting = false
    this.audio.playbackRate = rate
    this.setVideoRate(rate)
  }

  /** Seconds to add to a video time to get the audio time, or null while it is unknown. */
  private resolveOffset(): number | null {
    if (this.input.timeline !== 'program-date-time') {
      return 0
    }
    const videoStart = resolveHlsJsStartDate(this.input.getHls(), this.input.video.currentTime)
    const audioStart = readStartDate(this.audio)

    return typeof videoStart === 'number' && audioStart !== null
      ? (videoStart - audioStart) / 1000
      : null
  }

  private readonly applyPendingPosition = () => {
    const { video } = this.input
    if (this.audio.readyState < HTMLMediaElement.HAVE_METADATA) {
      return
    }
    if (this.needsStartAlignment) {
      if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.seeking) {
        return
      }
      this.needsStartAlignment = false
      this.audio.currentTime = video.currentTime
      return
    }
    if (this.pendingSeekTime === null) {
      return
    }
    const offset = this.resolveOffset()
    if (offset !== null) {
      this.audio.currentTime = Math.max(0, this.pendingSeekTime + offset)
      this.pendingSeekTime = null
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
    if (this.isVideoShown()) {
      this.playVideo()
    }
  }

  private readonly handleAudioPause = () => {
    this.input.video.pause()
  }

  private readonly handleVisibilityChange = () => {
    const { video } = this.input
    if (!this.isVideoShown()) {
      video.pause()
      return
    }
    if (document.hidden) {
      return
    }
    this.lastForegroundAt = performance.now()
    this.applyPendingPosition()
    if (!this.needsStartAlignment) {
      this.seekVideoToAudio()
    }
    if (!this.audio.paused) {
      this.playVideo()
    }
  }

  private seekVideoToAudio(): void {
    this.lastVideoSeekAt = performance.now()
    this.isCorrecting = false
    this.setVideoRate(this.rate)
    this.input.video.currentTime = this.currentTime
  }

  private readonly tick = () => {
    const { audio } = this
    const { video, timeline } = this.input
    if (
      timeline === 'program-date-time' &&
      resolveHlsJsStartDate(this.input.getHls(), video.currentTime) === 'unsupported'
    ) {
      this.input.onUnavailable()
      return
    }
    this.applyPendingPosition()
    if (audio.paused || !this.isVideoShown()) {
      return
    }
    if (audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
      video.pause()
      return
    }
    if (video.paused && !video.ended) {
      this.playVideo()
    }
    const isPositionKnown =
      !this.needsStartAlignment && this.pendingSeekTime === null && this.resolveOffset() !== null
    if (isPositionKnown && !audio.seeking && !video.seeking && !video.ended) {
      this.correctDrift(this.currentTime - video.currentTime)
    }
  }

  /** @param drift how far the video is behind the audio, in seconds. */
  private correctDrift(drift: number): void {
    const distance = Math.abs(drift)
    if (distance > DRIFT_SEEK_SECONDS) {
      if (performance.now() - this.lastVideoSeekAt >= SEEK_INTERVAL_MS) {
        this.seekVideoToAudio()
      }
      return
    }
    this.isCorrecting = distance > (this.isCorrecting ? DRIFT_STOP_SECONDS : DRIFT_START_SECONDS)
    if (!this.isCorrecting) {
      this.setVideoRate(this.rate)
      return
    }
    const correction = distance > DRIFT_FAST_SECONDS ? FAST_CORRECTION : SLOW_CORRECTION
    this.setVideoRate(this.rate * (1 + Math.sign(drift) * correction))
  }
}
