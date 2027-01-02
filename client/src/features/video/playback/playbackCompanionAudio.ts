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

/** How the audio and the video stand, for the display of requirements.md 9.4. */
export interface CompanionDiagnostics {
  /** Seconds of video time the audio is ahead of the video; NaN while unknown. */
  drift: number
  state: '無音' | '音声停止' | '映像停止' | '映像加速' | null
  videoReadyState: number
  audioReadyState: number
  /** Seconds the picture on the screen is behind the video's currentTime. */
  pictureLag: number
  /** Live: seconds to add to a time of the video to get the time of the audio; else null. */
  offset: number | null
  /** Sent to the server but not shown: where the times of the elements come from. */
  detail?: string
}

export interface CompanionAudioInput {
  video: HTMLVideoElement
  audio: HTMLAudioElement
  timeline: CompanionTimeline
  /**
   * With the `offset` timeline: seconds to add to a time of the video to get the time of the
   * audio. Null while unknown, 'unsupported' when it cannot be known.
   */
  getAudioOffset?: () => number | 'unsupported' | null
  /** With the `offset` timeline: the details sent with the diagnostics (requirements.md 9.4). */
  describeTimeline?: () => string
  /** Seconds the sound output lags (requirements.md 6.13); the video is held back by them. */
  getOutputDelay?: () => number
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
/** A frame older than this no longer tells where the picture on the screen is. */
const FRAME_STALE_MS = 500

/** How long the audio stays silent after a seek, waiting for the picture to move at the target. */
const SEEK_VIDEO_TIMEOUT_MS = 5000
/** How long the silent audio may take to load the position of the picture. */
const SEEK_AUDIO_TIMEOUT_MS = 3000
/** How long the audio stays paused while the video waits for data after a quality was fixed. */
const QUALITY_SWITCH_HOLD_MS = 8000
/** How long after a quality was fixed the video is watched for a wait for data, at most. */
const QUALITY_SWITCH_WATCH_MS = 15_000
/** How long the playing video may lack data before the audio is paused to wait for it. */
const STALL_HOLD_AFTER_MS = 1000

/**
 * After a seek while playing, the audio is silent until the picture moves at the target (`video`),
 * then is moved to the picture while the picture waits (`audio`).
 */
interface SeekSilence {
  stage: 'video' | 'audio'
  since: number
  /** After this long in the `video` stage, the audio is sounded without waiting more. */
  timeoutMs: number
  videoTime: number
}

/**
 * Watches the video for a wait for data: after a quality was fixed, until that quality plays, or
 * while the video lacks data for a second (the audio is then already paused).
 */
interface SwitchWatch {
  since: number
  /** When the audio was paused because the video lacks data; null while it plays. */
  heldSince: number | null
  /** The chosen quality plays: the watch ends once the audio plays again. */
  isDone: boolean
  /** The audio plays again after `QUALITY_SWITCH_HOLD_MS` even if the video still lacks data. */
  hasTimeLimit: boolean
}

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
  private isMutedByUser: boolean
  private silence: SeekSilence | null = null
  private switchWatch: SwitchWatch | null = null
  /** When the playing video began to lack data, outside a `switchWatch`. */
  private stalledSince: number | null = null
  /** The last frame the video put on the screen, from requestVideoFrameCallback. */
  private frame: { mediaTime: number; displayAt: number } | null = null
  private frameCallbackId: number | null = null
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
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the accessors below are not methods of this class
    const companion = this
    this.sound = {
      get muted() {
        return companion.isMutedByUser
      },
      set muted(muted: boolean) {
        companion.isMutedByUser = muted
        companion.applyMuted()
      },
      get volume() {
        return audio.volume
      },
      set volume(volume: number) {
        audio.volume = volume
      },
    }
    this.needsStartAlignment = timeline !== 'same'
    this.rate = video.playbackRate
    this.commandedRate = this.rate
    this.corrector = new DriftCorrector({
      setSpeed: (factor) => {
        this.setVideoRate(this.rate * factor)
      },
      seekVideo: (aheadSeconds) => {
        video.currentTime =
          this.currentTime + this.pictureLag() + (audio.paused ? 0 : aheadSeconds * this.rate)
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
    this.isMutedByUser = video.muted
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
    this.watchFrames()
  }

  detach(): void {
    if (this.isDetached) {
      return
    }
    this.isDetached = true
    clearInterval(this.timerId)
    if (this.frameCallbackId !== null) {
      this.input.video.cancelVideoFrameCallback(this.frameCallbackId)
      this.frameCallbackId = null
    }
    this.abortController.abort()
    this.corrector.interrupt()
    this.audio.pause()
    this.silence = null
    this.applyMuted()
    this.input.video.muted = this.isMutedByUser
    this.setVideoRate(this.rate)
  }

  /** Starts over with a new source of the audio, moved to the video's position. */
  restart(): void {
    const wasPlaying = !this.audio.paused || (this.switchWatch?.heldSince ?? null) !== null
    this.switchWatch = null
    this.stalledSince = null
    this.endSilence()
    this.corrector.reset()
    this.needsStartAlignment = this.input.timeline !== 'same'
    this.pendingSeekTime = null
    this.offsetUnknownSince = null
    if (wasPlaying) {
      void this.play().catch(() => undefined)
    }
  }

  /** The audio is paused only to wait for data of the video; to the user it still plays. */
  get isAudioWaitingForVideo(): boolean {
    return (this.switchWatch?.heldSince ?? null) !== null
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
    this.switchWatch = null
    this.stalledSince = null
    this.endSilence()
    this.audio.pause()
    this.input.video.pause()
  }

  seek(time: number): void {
    this.releaseSwitchHold()
    this.switchWatch = null
    this.stalledSince = null
    this.corrector.restart()
    this.input.video.currentTime = time
    this.needsStartAlignment = false
    this.pendingSeekTime = time
    this.applyPendingPosition()
    this.silenceUntilVideoMoves(time)
  }

  diagnostics(): CompanionDiagnostics {
    const { video } = this.input
    const offset = this.readOffset()
    const drift =
      this.needsStartAlignment || offset === null
        ? Number.NaN
        : this.audio.currentTime - offset - this.pictureTime()
    const state =
      this.silence !== null
        ? '無音'
        : (this.switchWatch?.heldSince ?? null) !== null
          ? '音声停止'
          : this.corrector.isHolding
            ? '映像停止'
            : this.corrector.isCatchingUp
              ? '映像加速'
              : null

    return {
      drift,
      state,
      videoReadyState: video.readyState,
      audioReadyState: this.audio.readyState,
      pictureLag: this.pictureLag(),
      offset: this.input.timeline === 'offset' ? offset : null,
      ...(this.input.describeTimeline !== undefined && { detail: this.input.describeTimeline() }),
    }
  }

  /** The video alone was reloaded, as on a quality switch: aligns the audio as after a seek. */
  restartDriftCorrection(): void {
    this.corrector.restart()
    // hls.js plays what it has loaded until the chosen quality plays, and the video may wait between.
    this.releaseSwitchHold()
    this.switchWatch = {
      since: performance.now(),
      heldSince: null,
      isDone: false,
      hasTimeLimit: true,
    }
  }

  /**
   * hls.js plays another quality that it chose by itself: iOS may stop the picture where its size
   * changes, so the drift correction starts over (requirements.md 8.6).
   */
  pictureSwitched(): void {
    this.corrector.restart()
  }

  /** The quality chosen before `restartDriftCorrection` plays. */
  videoReloaded(): void {
    if (this.switchWatch?.heldSince === null) {
      this.switchWatch = null
    } else if (this.switchWatch !== null) {
      this.switchWatch.isDone = true
    }
  }

  setPlaybackRate(rate: number): void {
    this.rate = rate
    this.corrector.reset()
    this.audio.playbackRate = rate
    this.setVideoRate(rate)
  }

  /** Seconds to add to a time of the video to get the time of the audio, null while unknown. */
  private readOffset(): number | null {
    const delay = this.input.getOutputDelay?.() ?? 0
    if (this.input.timeline !== 'offset') {
      return delay
    }
    const offset = this.input.getAudioOffset?.() ?? null

    return typeof offset === 'number' ? offset + delay : null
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

  /**
   * The audio plays on while the video loads, so it would sound ahead of the picture: it stays silent
   * until the video moves from `videoTime`, and is then moved to the picture (requirements.md 6.4).
   */
  private silenceUntilVideoMoves(videoTime: number): void {
    if (!this.audio.paused && this.isVideoShown()) {
      this.silence = {
        stage: 'video',
        since: performance.now(),
        timeoutMs: SEEK_VIDEO_TIMEOUT_MS,
        videoTime,
      }
      this.applyMuted()
    } else {
      this.endSilence()
    }
  }

  /**
   * Pauses the audio alone while the video waits for data after a quality was fixed, so that no
   * drift builds up (requirements.md 8.6).
   */
  private watchSwitch(watch: SwitchWatch): void {
    const { video } = this.input
    const now = performance.now()
    const hasData = video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA && !video.seeking
    if (watch.heldSince === null) {
      if (watch.isDone || now - watch.since >= QUALITY_SWITCH_WATCH_MS) {
        this.switchWatch = null
      } else if (!hasData && !this.audio.paused && !video.paused) {
        watch.heldSince = now
        this.corrector.interrupt()
        this.audio.pause()
      }
      return
    }
    const hasWaitedLong = watch.hasTimeLimit && now - watch.heldSince >= QUALITY_SWITCH_HOLD_MS
    if (hasData || hasWaitedLong) {
      this.releaseSwitchHold()
      if (watch.isDone || hasWaitedLong) {
        this.switchWatch = null
      }
    }
  }

  /**
   * Pauses the audio alone once the playing video has lacked data for a second, until the video has
   * data again; otherwise the audio plays on what it has loaded, as while the network is away, and
   * the drift grows without end (requirements.md 6.4).
   */
  private watchStall(): void {
    const { video } = this.input
    const lacksData = video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
    if (this.switchWatch !== null || video.paused || video.seeking || video.ended || !lacksData) {
      this.stalledSince = null
      return
    }
    const now = performance.now()
    this.stalledSince ??= now
    if (now - this.stalledSince < STALL_HOLD_AFTER_MS) {
      return
    }
    this.stalledSince = null
    this.switchWatch = { since: now, heldSince: now, isDone: true, hasTimeLimit: false }
    this.corrector.interrupt()
    this.audio.pause()
  }

  /** Plays the audio paused by `watchSwitch` or `watchStall` again. */
  private releaseSwitchHold(): void {
    const watch = this.switchWatch
    if (watch === null || watch.heldSince === null) {
      return
    }
    watch.heldSince = null
    this.corrector.restart()
    void this.audio.play().catch(() => undefined)
  }

  private applyMuted(): void {
    this.audio.muted = this.isMutedByUser || this.silence !== null
  }

  private endSilence(): void {
    if (this.silence === null) {
      return
    }
    this.silence = null
    this.applyMuted()
  }

  /** Sounds the audio again once it is at the picture after a seek (requirements.md 6.4). */
  private followSilence(silence: SeekSilence): void {
    const { audio } = this
    const { video } = this.input
    const now = performance.now()
    if (silence.stage === 'video') {
      const hasMoved =
        !video.seeking &&
        video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA &&
        video.currentTime !== silence.videoTime
      if (hasMoved) {
        const offset = this.readOffset()
        video.pause()
        if (offset !== null) {
          audio.currentTime = Math.max(0, video.currentTime + offset)
        }
        this.silence = {
          stage: 'audio',
          since: now,
          timeoutMs: SEEK_AUDIO_TIMEOUT_MS,
          videoTime: video.currentTime,
        }
        return
      }
      if (now - silence.since >= silence.timeoutMs) {
        this.finishSilence()
        return
      }
      silence.videoTime = video.currentTime
      if (video.paused && !video.ended) {
        this.playVideo()
      }
      return
    }
    const isAudioReady = !audio.seeking && audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
    if (isAudioReady || now - silence.since >= silence.timeoutMs) {
      this.finishSilence()
    }
  }

  private finishSilence(): void {
    this.endSilence()
    this.corrector.restart()
    if (this.isVideoShown()) {
      this.playVideo()
    }
  }

  /** Follows the frames the video puts on the screen (requirements.md 6.4). */
  private watchFrames(): void {
    const { video } = this.input
    if (this.isDetached || !('requestVideoFrameCallback' in video)) {
      return
    }
    this.frameCallbackId = video.requestVideoFrameCallback((_now, metadata) => {
      this.frame = { mediaTime: metadata.mediaTime, displayAt: metadata.expectedDisplayTime }
      this.watchFrames()
    })
  }

  /** Where the picture on the screen is, in the video's media time. */
  private pictureTime(): number {
    const { video } = this.input
    const frame = this.frame
    const now = performance.now()
    if (frame === null || now - frame.displayAt > FRAME_STALE_MS || video.paused || video.seeking) {
      return video.currentTime
    }

    return frame.mediaTime + ((now - frame.displayAt) / 1000) * video.playbackRate
  }

  /** Seconds the picture on the screen is behind the video's currentTime. */
  private pictureLag(): number {
    return this.input.video.currentTime - this.pictureTime()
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
    // The audio paused alone while the video waits for data keeps the video loading.
    if ((this.switchWatch?.heldSince ?? null) === null) {
      this.input.video.pause()
    }
  }

  private readonly handleVisibilityChange = () => {
    const { video } = this.input
    if (!this.isVideoShown()) {
      // The audio plays on in the background, where the video does not play anyway.
      this.releaseSwitchHold()
      this.switchWatch = null
      this.stalledSince = null
      this.corrector.interrupt()
      video.pause()
      return
    }
    if (document.hidden) {
      return
    }
    this.lastForegroundAt = performance.now()
    this.applyPendingPosition()
    this.corrector.restart()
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
    if (this.switchWatch !== null && this.isVideoShown()) {
      this.watchSwitch(this.switchWatch)
    }
    if (audio.paused || !this.isVideoShown()) {
      return
    }
    if (this.silence !== null) {
      this.followSilence(this.silence)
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
    this.watchStall()
    if (audio.paused) {
      return
    }
    const isPositionKnown =
      !this.needsStartAlignment && this.pendingSeekTime === null && this.readOffset() !== null
    if (isPositionKnown && !audio.seeking && !video.seeking && !video.ended) {
      this.corrector.update((this.currentTime - this.pictureTime()) / this.rate)
    }
  }
}
