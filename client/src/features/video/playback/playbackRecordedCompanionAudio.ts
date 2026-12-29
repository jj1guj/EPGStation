/**
 * How far ahead of its target an element has to be sent, in seconds of real time. Learned from the
 * drift that is left, and kept by the owner so that the next stream starts with what was learned.
 */
export interface CompanionLeads {
  /** An audio seek that joins the running video. */
  audioSeek: number
  /** A video seek that joins the running audio. */
  videoSeek: number
  /** Starting the held video when the audio reaches it. */
  videoStart: number
}

/** Measured on an iPhone. */
export const INITIAL_COMPANION_LEADS: CompanionLeads = {
  audioSeek: 0.42,
  videoSeek: 0.2,
  videoStart: 0,
}

/** A seek takes a different time in a recording and in a live stream. */
const LEADS_KEYS = { recorded: 'CompanionAudioLeads', live: 'LiveCompanionAudioLeads' }
export type CompanionLeadsKind = keyof typeof LEADS_KEYS

/** What was learned about this device, also by earlier runs of the app. */
export function readCompanionLeads(kind: CompanionLeadsKind): CompanionLeads {
  const leads = { ...INITIAL_COMPANION_LEADS }
  try {
    const saved = JSON.parse(localStorage.getItem(LEADS_KEYS[kind]) ?? '{}') as Record<
      string,
      unknown
    >
    for (const key of Object.keys(leads) as (keyof CompanionLeads)[]) {
      const value = saved[key]
      if (typeof value === 'number' && value >= -PREROLL_SECONDS && value <= MAX_LEAD_SECONDS) {
        leads[key] = value
      }
    }
  } catch {
    // Learned again.
  }
  return leads
}

export function saveCompanionLeads(kind: CompanionLeadsKind, leads: CompanionLeads): void {
  try {
    localStorage.setItem(LEADS_KEYS[kind], JSON.stringify(leads))
  } catch {
    // Learned again by the next run.
  }
}

export interface RecordedCompanionAudioInput {
  video: HTMLVideoElement
  audio: HTMLAudioElement
  leads: CompanionLeads
  /** Seconds from a video time to the audio time, for live HLS (see resolveLiveAudioOffset). */
  getAudioOffset?: () => number | 'unsupported' | null
  /** The browser refused to play sound without a user gesture; both elements are paused. */
  onPlayRejected: () => void
  /**
   * The audio cannot be used for this media URL, or (`timeline`) its time cannot be matched to the
   * video's, which no other URL of the same stream would change.
   */
  onUnavailable: (reason?: 'timeline') => void
  /** The picture stands still although it should run, or runs again. */
  onWaitingChange?: (isWaiting: boolean) => void
  /** `leads` has changed. */
  onLeadsLearned?: () => void
}

type Phase = 'idle' | 'start' | 'hold' | 'join' | 'collect' | 'playing' | 'away' | 'return'

const TICK_MS = 40
/** How long after returning to the foreground iOS may resume the interrupted video by itself. */
const FOREGROUND_GRACE_MS = 1000
/** The sound starts this long before the held picture. */
const PREROLL_SECONDS = 0.4
/** The picture counts as running once its frames have advanced by this much. */
const RUNNING_SECONDS = 0.06
/** A held position further off than this is aligned again instead of being resumed. */
const RESUMABLE_SECONDS = { behind: 0.2, ahead: 1 }

/** iOS does not always report a lack of data, so a picture that stands still counts as one. */
const STALL_MS = { withoutData: 200, withData: 1000 }
const SHOW_WAITING_MS = 700
/** How long a running picture stays silent for a sound that is still loading. */
const MAX_JOIN_WAIT_MS = 5000

const CHAINED_SEEK_MS = 500
const COLLECT_SEEKS_MS = 300
const MAX_SEEK_WAIT_MS = 6000

/** iOS moves the time it reports by 0.1 to 0.2 seconds for a while after an audio seek. */
const SETTLE_MS = { audio: 2500, video: 400, quality: 1000 }
const DRIFT_SAMPLES = 7
const TOLERATED_SECONDS = { audioSeek: 0.15, videoSeek: 0.15, videoStart: 0.25 }
/** A larger drift comes from missing data, not from the time a seek takes. */
const MAX_LEARNED_SECONDS = 0.6
const MAX_LEAD_SECONDS = 1

/** How long the picture waits for an audio that does not get ready, first and after `restart()`. */
const AUDIO_START_TIMEOUT_MS = { first: 5000, restarted: 8000 }

/** How long a playing live audio may stay without a time that matches the video's. */
const TIMELINE_TIMEOUT_MS = 5000

const WATCH_INTERVAL_MS = 1000
const WATCH_TOLERATED_SECONDS = 0.3
const WATCH_STRIKES = 3
const FIRST_RESYNC_INTERVAL_MS = 10_000
const MAX_RESYNC_INTERVAL_MS = 60_000

function isInPictureInPicture(video: HTMLVideoElement): boolean {
  return (
    (video as HTMLVideoElement & { webkitPresentationMode?: string }).webkitPresentationMode ===
      'picture-in-picture' || document.pictureInPictureElement === video
  )
}

function isLoaded(media: HTMLMediaElement, time: number): boolean {
  const { buffered } = media
  for (let index = 0; index < buffered.length; index += 1) {
    if (time >= buffered.start(index) && time <= buffered.end(index)) {
      return true
    }
  }
  return false
}

interface DriftCheck {
  lead: keyof CompanionLeads
  startsAt: number
  samples: number[]
  /** The time an audio seek takes is only typical when it did not have to load. */
  isTypical: boolean
}

/**
 * Plays the sound of a video in an `<audio>` element, with the `<video>` muted. iOS suspends every
 * `<video>` in the background, muted or not, but lets an `<audio>` element play on. It also stops an
 * element for a moment on every change of its speed, so the two are aligned by seeks alone, and only
 * the audio is moved while the picture is being watched. Used for a recording that is played
 * directly and for live HLS. All times taken and returned are in the video's media time. The states are described in design.md, バックグラウンド再生.
 */
export class RecordedCompanionAudio {
  readonly audio: HTMLAudioElement
  /** Takes the user's mute and volume. */
  readonly sound: Pick<HTMLMediaElement, 'muted' | 'volume'> = this
  private readonly input: RecordedCompanionAudioInput
  private readonly timerId: ReturnType<typeof setInterval>
  private readonly abortController = new AbortController()
  private phase: Phase = 'idle'
  private rate: number
  /** The speed last written to the video, to tell it from a change made on the element itself. */
  private commandedRate: number
  private isMutedByUser: boolean
  /** The audio is muted because it is not at the position of the picture. */
  private isSilent = false
  /** The audio could be played once. Until then it is not muted by the alignment. */
  private hasAudioLoaded = false
  private audioTimeoutMs = AUDIO_START_TIMEOUT_MS.first
  private audioAwaitedSince: number | null = null
  /** The audio stands where the viewer is, so that playback can resume from it. */
  private isAligned = false
  /** The audio went on while the video was stopped. */
  private isVideoStale = false
  /** True until a play() call settles, during which the video's own `play` event is expected. */
  private isStarting = false
  private isDetached = false
  private lastForegroundAt = -Infinity
  private stoppedAt = -Infinity
  private frameCallbackId: number | null = null
  private firstFrameTime: number | null = null
  private hasFrame = false
  private isRunning = false
  private ranSince: number | null = null
  private seekTarget = 0
  private seekRequestedAt = -Infinity
  private seekStartedAt = -Infinity
  private hasSeekLanded = true
  /** An audio position that waits until the audio can be moved. */
  private pendingAudioTime: number | null = null
  private check: DriftCheck | null = null
  private corrections = 0
  private watchedAt = 0
  private strikes = 0
  private resyncedAt = -Infinity
  private videoTime = 0
  private videoMovedAt = -Infinity
  private isWaiting = false
  private resyncIntervalMs = FIRST_RESYNC_INTERVAL_MS
  private timelineUnknownSince: number | null = null

  constructor(input: RecordedCompanionAudioInput) {
    const { video, audio } = input
    this.input = input
    this.audio = audio
    this.rate = video.playbackRate
    this.commandedRate = this.rate
    this.isMutedByUser = video.muted
    audio.muted = video.muted
    video.muted = true

    const { signal } = this.abortController
    video.addEventListener('play', this.handleVideoPlay, { signal })
    video.addEventListener('pause', this.handleVideoPause, { signal })
    video.addEventListener('waiting', this.handleVideoWaiting, { signal })
    video.addEventListener('ratechange', this.handleVideoRateChange, { signal })
    video.addEventListener('resize', this.handleVideoResize, { signal })
    audio.addEventListener('play', this.handleAudioPlay, { signal })
    audio.addEventListener('pause', this.handleAudioPause, { signal })
    audio.addEventListener(
      'error',
      () => {
        input.onUnavailable()
      },
      { signal },
    )
    audio.addEventListener('canplay', this.applyMuted, { signal })
    document.addEventListener('visibilitychange', this.handleVisibilityChange, { signal })
    this.requestFrame()
    this.timerId = setInterval(this.tick, TICK_MS)
  }

  detach(): void {
    if (this.isDetached) {
      return
    }
    const { video } = this.input
    this.isDetached = true
    clearInterval(this.timerId)
    this.abortController.abort()
    if (this.frameCallbackId !== null) {
      video.cancelVideoFrameCallback(this.frameCallbackId)
    }
    this.audio.pause()
    video.muted = this.isMutedByUser
    this.setWaiting(false)
  }

  get playbackRate(): number {
    return this.rate
  }

  get muted(): boolean {
    return this.isMutedByUser
  }

  set muted(muted: boolean) {
    this.isMutedByUser = muted
    this.applyMuted()
  }

  get volume(): number {
    return this.audio.volume
  }

  set volume(volume: number) {
    this.audio.volume = volume
  }

  get currentTime(): number {
    if (this.phase === 'collect') {
      return this.seekTarget
    }
    if (this.pendingAudioTime !== null) {
      return this.pendingAudioTime
    }
    const isAudioLeading =
      this.phase === 'playing' ||
      this.phase === 'away' ||
      this.phase === 'return' ||
      (this.phase === 'idle' && this.isAligned)

    return (isAudioLeading ? this.audioTime : null) ?? this.input.video.currentTime
  }

  play(): Promise<void> {
    if (!this.audio.paused) {
      return Promise.resolve()
    }
    this.isStarting = true
    this.begin()
    // The audio has to be audible at this moment, or a missing permission would go unnoticed. All
    // of this has to stay synchronous: iOS only accepts it inside the user's gesture.
    this.audio.muted = this.isMutedByUser
    const started = this.audio.play()
    this.applyMuted()

    return started
      .finally(() => {
        this.isStarting = false
      })
      .catch((error: unknown) => {
        // AbortError only means that a pause or a new source came first, and NotSupportedError is
        // reported by the `error` event as well.
        const name = (error as Error | undefined)?.name
        if (!this.isDetached && name !== 'AbortError' && name !== 'NotSupportedError') {
          this.settlePaused()
          this.input.onPlayRejected()
        }
        throw error
      })
  }

  pause(): void {
    this.audio.pause()
    this.settlePaused()
  }

  /** Starts over with a new source in the audio element. */
  restart(): void {
    this.phase = 'idle'
    this.audio.pause()
    this.isAligned = false
    this.hasAudioLoaded = false
    this.audioTimeoutMs = AUDIO_START_TIMEOUT_MS.restarted
    this.audioAwaitedSince = null
    this.audio.playbackRate = this.rate
    void this.play().catch(() => undefined)
  }

  seek(time: number): void {
    const now = performance.now()
    const isChained =
      now - this.seekRequestedAt < CHAINED_SEEK_MS ||
      this.phase === 'collect' ||
      this.isSeekInFlight(now)
    this.seekTarget = time
    this.corrections = 0
    this.resyncIntervalMs = FIRST_RESYNC_INTERVAL_MS
    if (!this.isVideoShown()) {
      this.isVideoStale = true
      this.isAligned = true
      this.moveLoneAudio(time)
      return
    }
    this.pendingAudioTime = null
    if (this.audio.paused) {
      this.isAligned = false
      this.input.video.currentTime = time
      return
    }
    this.seekRequestedAt = now
    this.setSilent(true)
    this.check = null
    if (isChained) {
      this.phase = 'collect'
      return
    }
    this.startSeek()
  }

  setPlaybackRate(rate: number): void {
    this.rate = rate
    this.audio.playbackRate = rate
    this.setVideoRate(rate)
    if (this.phase === 'playing') {
      this.corrections = 0
      this.measureLater('audioSeek')
    }
  }

  /** Null while it is unknown. */
  private get audioOffset(): number | null {
    const offset = this.input.getAudioOffset === undefined ? 0 : this.input.getAudioOffset()

    return offset === 'unsupported' ? null : offset
  }

  /** The audio position in the video's time, or null while it is unknown. */
  private get audioTime(): number | null {
    const offset = this.audioOffset

    return this.audio.readyState < HTMLMediaElement.HAVE_METADATA || offset === null
      ? null
      : this.audio.currentTime - offset
  }

  /** Returns false when the audio cannot be moved yet. */
  private moveAudio(time: number): boolean {
    const offset = this.audioOffset
    if (this.audioTime === null || offset === null) {
      return false
    }
    this.pendingAudioTime = null
    this.audio.currentTime = Math.max(0, time + offset)
    return true
  }

  /** For an audio that sounds without the video: the tick tries again until it can be moved. */
  private moveLoneAudio(time: number): void {
    if (!this.moveAudio(time)) {
      this.pendingAudioTime = time
    }
  }

  private setSilent(isSilent: boolean): void {
    this.isSilent = isSilent
    this.applyMuted()
  }

  private readonly applyMuted = (): void => {
    this.hasAudioLoaded ||= this.audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
    const muted = this.isMutedByUser || (this.isSilent && this.hasAudioLoaded)
    if (this.audio.muted !== muted) {
      this.audio.muted = muted
    }
  }

  /** Whether the picture has waited too long for an audio that does not get ready. */
  private isAudioOverdue(now: number): boolean {
    const isAwaited =
      (this.phase === 'hold' || (this.phase === 'join' && this.isRunning)) && !this.hasAudioLoaded
    this.audioAwaitedSince = isAwaited ? (this.audioAwaitedSince ?? now) : null

    return this.audioAwaitedSince !== null && now - this.audioAwaitedSince >= this.audioTimeoutMs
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

  /** Chooses how playback starts, and the state of the video for it; the caller plays the audio. */
  private begin(): void {
    const { video } = this.input
    this.corrections = 0
    this.check = null
    if (this.audio.ended) {
      video.currentTime = 0
      this.isAligned = false
    }
    if (!this.isVideoShown()) {
      this.leaveVideo()
      return
    }
    if (!this.hasFrame || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      this.phase = 'start'
      this.isAligned = false
      this.isSilent = true
      this.playVideo()
      return
    }
    const ahead = (video.currentTime - (this.audioTime ?? Infinity)) / this.rate
    this.isAligned &&= ahead >= -RESUMABLE_SECONDS.behind && ahead <= RESUMABLE_SECONDS.ahead
    this.isSilent = !this.isAligned
    this.holdVideo()
  }

  private holdVideo(): void {
    this.phase = 'hold'
    this.check = null
    this.input.video.pause()
  }

  private settlePaused(): void {
    const { video } = this.input
    if (this.phase === 'collect') {
      video.currentTime = this.seekTarget
    }
    if (this.phase !== 'idle') {
      this.isAligned = !this.isSilent
      this.phase = 'idle'
    }
    this.check = null
    this.setSilent(false)
    video.pause()
  }

  /** The audio goes on alone: the page is hidden, or iOS is about to hide it. */
  private leaveVideo(): void {
    if (!this.isAligned || this.isSilent) {
      this.moveLoneAudio(this.phase === 'collect' ? this.seekTarget : this.input.video.currentTime)
    }
    this.phase = 'away'
    this.isAligned = true
    this.isVideoStale = true
    this.hasSeekLanded = true
    this.check = null
    this.stoppedAt = performance.now()
    this.setSilent(false)
  }

  private returnToVideo(): void {
    const { video } = this.input
    const time = this.audioTime
    if (time === null) {
      return
    }
    this.isVideoStale = false
    if (this.audio.paused) {
      video.currentTime = time
      return
    }
    this.phase = 'return'
    this.corrections = 0
    this.watchFrames()
    video.currentTime = time + this.input.leads.videoSeek * this.rate
    this.playVideo()
  }

  private isSeekInFlight(now: number): boolean {
    return !this.hasSeekLanded && now - this.seekStartedAt < MAX_SEEK_WAIT_MS
  }

  private startSeek(): void {
    const { video } = this.input
    this.phase = 'join'
    this.hasSeekLanded = false
    this.seekStartedAt = performance.now()
    this.watchFrames()
    video.currentTime = this.seekTarget
    // Loads the sound, still silent, while the picture loads. A seek to a place that is not loaded
    // takes far longer than the lead of joinVideo() allows for.
    this.moveAudio(this.seekTarget)
    if (video.paused) {
      this.playVideo()
    }
  }

  private isAudioReadyToJoin(now: number): boolean {
    this.ranSince ??= now

    return (
      (!this.audio.seeking && this.audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) ||
      now - this.ranSince >= MAX_JOIN_WAIT_MS
    )
  }

  /** Brings the sound to the picture that has started to run. */
  private joinVideo(): void {
    const { video, leads } = this.input
    const time = video.currentTime + leads.audioSeek * this.rate
    const isTypical = isLoaded(this.audio, time + (this.audioOffset ?? 0))
    if (!this.moveAudio(time)) {
      return
    }
    this.phase = 'playing'
    this.isAligned = true
    this.setSilent(false)
    this.measureLater('audioSeek', isTypical)
  }

  private measureLater(lead: keyof CompanionLeads, isTypical = true): void {
    const settleMs = lead === 'videoSeek' ? SETTLE_MS.video : SETTLE_MS.audio
    this.check = { lead, startsAt: performance.now() + settleMs, samples: [], isTypical }
    this.strikes = 0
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

  private readonly handleVideoPause = () => {
    if (
      this.audio.paused ||
      !this.input.video.paused ||
      this.input.video.ended ||
      this.phase === 'hold' ||
      this.phase === 'away'
    ) {
      return
    }
    // iOS stops the video shortly before it reports that the page is hidden.
    this.leaveVideo()
  }

  private readonly handleVideoWaiting = () => {
    if (this.input.video.seeking) {
      return
    }
    if (this.phase === 'playing') {
      this.waitForVideo()
    } else if (this.phase === 'join' || this.phase === 'return') {
      this.watchFrames()
    }
  }

  /** HLS has changed the quality, which may stop the picture for a moment. */
  private readonly handleVideoResize = () => {
    if (this.phase === 'playing') {
      const settledAt = this.check?.startsAt ?? 0
      this.corrections = 0
      this.measureLater('audioSeek', false)
      if (this.check !== null) {
        this.check.startsAt = Math.max(settledAt, performance.now() + SETTLE_MS.quality)
      }
    }
  }

  private waitForVideo(): void {
    this.setSilent(true)
    this.check = null
    this.phase = 'join'
    this.watchFrames()
  }

  private isVideoStalled(now: number): boolean {
    const { video } = this.input
    const limitMs =
      video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
        ? STALL_MS.withoutData
        : STALL_MS.withData

    return !video.paused && !video.ended && now - this.videoMovedAt >= limitMs
  }

  private setWaiting(isWaiting: boolean): void {
    if (this.isWaiting !== isWaiting) {
      this.isWaiting = isWaiting
      this.input.onWaitingChange?.(isWaiting)
    }
  }

  private readonly handleVideoRateChange = () => {
    const { playbackRate } = this.input.video
    if (playbackRate !== this.commandedRate) {
      this.setPlaybackRate(playbackRate)
    }
  }

  private readonly handleAudioPlay = () => {
    if (this.audio.paused || this.phase !== 'idle') {
      return
    }
    // Resumed by the system instead of by play().
    this.begin()
    this.applyMuted()
  }

  private readonly handleAudioPause = () => {
    if (this.audio.paused) {
      this.settlePaused()
    }
  }

  private readonly handleVisibilityChange = () => {
    if (!this.isVideoShown()) {
      if (!this.audio.paused && this.phase !== 'away') {
        this.leaveVideo()
      }
      this.input.video.pause()
      return
    }
    if (document.hidden) {
      return
    }
    this.lastForegroundAt = performance.now()
    if (this.isVideoStale) {
      this.returnToVideo()
    }
  }

  private watchFrames(): void {
    this.firstFrameTime = null
    this.isRunning = false
    this.ranSince = null
  }

  private requestFrame(): void {
    const { video } = this.input
    if ('requestVideoFrameCallback' in video) {
      this.frameCallbackId = video.requestVideoFrameCallback((_now, { mediaTime }) => {
        this.noteFrame(mediaTime)
        this.requestFrame()
      })
    }
  }

  private noteFrame(time: number): void {
    const { video } = this.input
    if (video.seeking || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      return
    }
    this.hasFrame = true
    this.hasSeekLanded = true
    const advanced = this.firstFrameTime === null ? -1 : time - this.firstFrameTime
    if (advanced < 0 || advanced > 1) {
      this.firstFrameTime = time
    } else if (
      advanced >= RUNNING_SECONDS &&
      video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
    ) {
      this.isRunning = true
    }
  }

  private readonly tick = () => {
    const { video } = this.input
    const now = performance.now()
    if (video.currentTime !== this.videoTime) {
      this.videoTime = video.currentTime
      this.videoMovedAt = now
    }
    this.advance(now)
    const isExpected =
      this.phase === 'idle' ? video.seeking : this.phase !== 'playing' && this.phase !== 'away'
    this.setWaiting(isExpected && now - this.videoMovedAt >= SHOW_WAITING_MS)
  }

  private advance(now: number): void {
    const { audio } = this
    const { video, getAudioOffset } = this.input
    if (getAudioOffset !== undefined && this.isTimelineLost(getAudioOffset(), now)) {
      this.input.onUnavailable('timeline')
      return
    }
    if (this.pendingAudioTime !== null && (this.phase === 'away' || audio.paused)) {
      this.moveAudio(this.pendingAudioTime)
    }
    if (this.frameCallbackId === null && !video.paused) {
      this.noteFrame(video.currentTime)
    }
    if (audio.paused) {
      return
    }
    if (!this.isVideoShown()) {
      if (this.phase !== 'away') {
        this.leaveVideo()
        video.pause()
      }
      return
    }
    this.applyMuted()
    if (this.isAudioOverdue(now)) {
      console.warn('background audio does not get ready')
      this.audioAwaitedSince = null
      this.input.onUnavailable()
      return
    }

    switch (this.phase) {
      case 'start':
        if (this.hasFrame) {
          this.holdVideo()
        }
        break
      case 'hold':
        this.tickHold()
        break
      case 'collect':
        if (now - this.seekRequestedAt >= COLLECT_SEEKS_MS && !this.isSeekInFlight(now)) {
          this.startSeek()
        }
        break
      case 'join':
        if (video.ended) {
          this.pause()
        } else if (this.isRunning && this.isAudioReadyToJoin(now)) {
          this.joinVideo()
        }
        break
      case 'return':
        if (this.isRunning) {
          this.phase = 'playing'
          this.measureLater('videoSeek')
        }
        break
      case 'away':
        // The video was stopped although the page stayed visible.
        if (now - this.stoppedAt >= FOREGROUND_GRACE_MS) {
          this.returnToVideo()
        }
        break
      case 'playing':
        this.tickPlaying(now)
        break
      case 'idle':
        break
    }
  }

  /** A live audio whose time stays unknown although it plays would hold the picture for ever. */
  private isTimelineLost(offset: number | 'unsupported' | null, now: number): boolean {
    if (offset === 'unsupported') {
      return true
    }
    const isUnknown =
      offset === null &&
      !this.audio.paused &&
      this.audio.readyState >= HTMLMediaElement.HAVE_METADATA
    this.timelineUnknownSince = isUnknown ? (this.timelineUnknownSince ?? now) : null
    if (
      this.timelineUnknownSince === null ||
      now - this.timelineUnknownSince < TIMELINE_TIMEOUT_MS
    ) {
      return false
    }
    console.warn('the time of the background audio cannot be matched')
    this.timelineUnknownSince = null
    return true
  }

  private tickHold(): void {
    const { audio } = this
    const { video, leads } = this.input
    if (!this.isAligned) {
      if (this.moveAudio(video.currentTime - PREROLL_SECONDS * this.rate)) {
        this.isAligned = true
        this.setSilent(false)
      }
      return
    }
    const time = this.audioTime
    if (
      time === null ||
      audio.seeking ||
      audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA ||
      time < video.currentTime - leads.videoStart * this.rate
    ) {
      return
    }
    this.phase = 'playing'
    this.videoMovedAt = performance.now()
    this.playVideo()
    this.measureLater('videoStart')
  }

  private tickPlaying(now: number): void {
    if (this.isVideoStalled(now)) {
      this.waitForVideo()
      return
    }
    const { audio } = this
    const { video } = this.input
    const time = this.audioTime
    if (
      time === null ||
      audio.seeking ||
      video.seeking ||
      video.paused ||
      audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA ||
      video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
    ) {
      return
    }
    const ahead = (video.currentTime - time) / this.rate
    if (this.check !== null) {
      if (now >= this.check.startsAt) {
        this.check.samples.push(ahead)
      }
      if (this.check.samples.length >= DRIFT_SAMPLES) {
        this.finishCheck(this.check)
      }
      return
    }
    if (now - this.watchedAt < WATCH_INTERVAL_MS) {
      return
    }
    this.watchedAt = now
    this.strikes = Math.abs(ahead) > WATCH_TOLERATED_SECONDS ? this.strikes + 1 : 0
    if (this.strikes >= WATCH_STRIKES && now - this.resyncedAt >= this.resyncIntervalMs) {
      this.resyncIntervalMs = Number.isFinite(this.resyncedAt)
        ? Math.min(this.resyncIntervalMs * 2, MAX_RESYNC_INTERVAL_MS)
        : this.resyncIntervalMs
      this.resyncedAt = now
      this.joinVideo()
    }
  }

  /** Learns from the drift that is left after an alignment, and corrects a large one. */
  private finishCheck({ lead, samples, isTypical }: DriftCheck): void {
    const { leads } = this.input
    const ahead = [...samples].sort((a, b) => a - b)[Math.floor(DRIFT_SAMPLES / 2)] ?? 0
    this.check = null
    const isLearnable = isTypical && Math.abs(ahead) <= MAX_LEARNED_SECONDS
    if (isLearnable) {
      const next = leads[lead] + (lead === 'audioSeek' ? ahead : -ahead)
      leads[lead] = Math.min(MAX_LEAD_SECONDS, Math.max(-PREROLL_SECONDS, next))
      this.input.onLeadsLearned?.()
    }
    if (Math.abs(ahead) > TOLERATED_SECONDS[lead] && this.corrections < (isLearnable ? 1 : 3)) {
      this.corrections += 1
      this.joinVideo()
    }
  }
}
