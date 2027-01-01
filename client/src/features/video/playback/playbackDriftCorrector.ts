const SETTLE_MS = 1000
/** Drifts up to this are left alone, so that the drift stays within 0.1 seconds. */
const TOLERATED_SECONDS = 0.08
/** How long a drift beyond `TOLERATED_SECONDS` has to last before it is corrected. */
const LASTING_MS = 1000
const MAX_HOLD_SECONDS = 3
const MAX_SPEEDUP_SECONDS = 1
const SPEEDUP = 1.15
const FIRST_INTERVAL_MS = 2000
const MAX_INTERVAL_MS = 10_000
const MAX_SEEK_INTERVAL_MS = 60_000
const FIRST_SEEK_INTERVAL_MS = 2000
/** For a while after the position was changed on purpose, a drift beyond this is seeked. */
const AFTER_RESTART_SEEK_SECONDS = 0.25
const AFTER_RESTART_MS = 10_000
const MAX_RATE_CHANGE_COST_SECONDS = 0.6
/** How long after the freeze of a speed change the catching up is measured from. */
const SPEEDUP_MEASURE_AFTER_MS = 500
/** Over this long, the video has to catch up by at least half of what the faster speed gives. */
const SPEEDUP_CHECK_MS = 2000
const MAX_SEEK_COST_SECONDS = 2

export interface DriftCorrectorInput {
  /** Sets the video's speed as a multiple of the speed the user chose. */
  setSpeed: (factor: number) => void
  seekVideo: (aheadSeconds: number) => void
  pauseVideo: () => void
  resumeVideo: () => void
}

/**
 * Brings the video back to the audio with as few interventions as possible. On iOS every speed
 * change freezes the picture for about 0.25 seconds and a seek for longer, so each correction
 * allows for the freeze it causes, learns from what is left afterwards, and is not repeated soon.
 * All drifts are how far the video is behind the audio, in seconds of real time. A drift that only
 * a seek corrects (the video stopped alone for seconds, as on a quality switch) does not wait for
 * the interval of the speed corrections: the seeks have an interval of their own.
 */
export class DriftCorrector {
  private readonly input: DriftCorrectorInput
  private rateChangeCost = 0.25
  private seekCost = 0.5
  private lastAction: 'speedup' | 'seek' | null = null
  private isSpeedingUp = false
  /** From when the catching up at the faster speed is measured, and the drift then (null until). */
  private speedup: { from: number; drift: number | null } = { from: 0, drift: null }
  private holdTimerId: ReturnType<typeof setTimeout> | null = null
  private settledAt = 0
  private intervalMs = FIRST_INTERVAL_MS
  private nextCorrectionAt = 0
  private seekIntervalMs = FIRST_SEEK_INTERVAL_MS
  private lastSeekAt = -Infinity
  private nextSeekAt = 0
  private seeksSmallDriftUntil = 0
  /** When the drift went beyond `TOLERATED_SECONDS`; null while it is within. */
  private overSince: number | null = null
  /** When the drift came within `TOLERATED_SECONDS`; null while it is beyond. */
  private withinSince: number | null = null
  /** A speed or hold correction was made, and its result is not measured yet. */
  private isCorrectionUnmeasured = false

  constructor(input: DriftCorrectorInput) {
    this.input = input
  }

  /** The video plays faster on purpose, to catch up with the audio. */
  get isCatchingUp(): boolean {
    return this.isSpeedingUp
  }

  /** The video is paused on purpose, to let the audio catch up. */
  get isHolding(): boolean {
    return this.holdTimerId !== null
  }

  /** Playback was interrupted: drop the correction under way and measure again. */
  interrupt(): void {
    if (this.holdTimerId !== null) {
      clearTimeout(this.holdTimerId)
      this.holdTimerId = null
    }
    if (this.isSpeedingUp) {
      this.isSpeedingUp = false
      this.input.setSpeed(1)
    }
    this.lastAction = null
    this.settle()
  }

  /** The position was changed on purpose, so the next correction need not wait. */
  reset(): void {
    this.seeksSmallDriftUntil = 0
    this.interrupt()
    this.isCorrectionUnmeasured = false
    this.intervalMs = FIRST_INTERVAL_MS
    this.nextCorrectionAt = 0
    this.seekIntervalMs = FIRST_SEEK_INTERVAL_MS
    this.nextSeekAt = 0
  }

  /**
   * The user moved the position, or the video alone was reloaded: like `reset`, and for the next
   * 10 seconds a drift beyond 0.25 seconds is seeked. The video often stops for data then, and a
   * speed change would take seconds to catch up.
   */
  restart(): void {
    this.reset()
    this.seeksSmallDriftUntil = performance.now() + AFTER_RESTART_MS
  }

  /** Seeks the video to where the audio will be once the seek is done. */
  seek(): void {
    this.interrupt()
    this.input.seekVideo(this.seekCost)
    this.lastAction = 'seek'
    this.settle()
  }

  update(drift: number): void {
    const now = performance.now()
    if (this.isSpeedingUp) {
      const { speedup } = this
      if (speedup.drift === null && now >= speedup.from) {
        speedup.drift = drift
      }
      const elapsedMs = now - speedup.from
      if (
        speedup.drift !== null &&
        elapsedMs >= SPEEDUP_CHECK_MS &&
        speedup.drift - drift < ((SPEEDUP - 1) * elapsedMs) / 1000 / 2
      ) {
        // iOS sometimes keeps playing at the old speed: the seek does not depend on it.
        this.isSpeedingUp = false
        this.input.setSpeed(1)
        this.lastSeekAt = now
        this.nextSeekAt = now + this.seekIntervalMs
        this.seek()
        return
      }
      if (drift <= -this.rateChangeCost) {
        this.isSpeedingUp = false
        this.input.setSpeed(1)
        this.lastAction = 'speedup'
        this.settle()
      } else if (drift > MAX_SPEEDUP_SECONDS + MAX_RATE_CHANGE_COST_SECONDS) {
        this.interrupt()
      }
      return
    }
    if (this.isHolding || now < this.settledAt) {
      this.overSince = null
      this.withinSince = null
      return
    }
    this.learn(drift)
    if (this.isCorrectionUnmeasured) {
      // The interval grows only while the corrections do not bring the drift within the tolerance.
      this.isCorrectionUnmeasured = false
      this.intervalMs =
        Math.abs(drift) <= TOLERATED_SECONDS
          ? FIRST_INTERVAL_MS
          : Math.min(this.intervalMs * 2, MAX_INTERVAL_MS)
    }
    if (
      drift > MAX_SPEEDUP_SECONDS ||
      drift < -MAX_HOLD_SECONDS ||
      (now < this.seeksSmallDriftUntil && Math.abs(drift) > AFTER_RESTART_SEEK_SECONDS)
    ) {
      if (now >= this.nextSeekAt) {
        this.lastSeekAt = now
        this.nextSeekAt = now + this.seekIntervalMs
        this.seekIntervalMs = Math.min(this.seekIntervalMs * 2, MAX_SEEK_INTERVAL_MS)
        this.seek()
      }
      return
    }
    if (Math.abs(drift) <= TOLERATED_SECONDS) {
      this.overSince = null
      this.withinSince ??= now
      if (now - this.withinSince >= LASTING_MS) {
        // The video stays with the audio again: the next seek may come soon again. A frozen video
        // only passes by the audio.
        this.seekIntervalMs = FIRST_SEEK_INTERVAL_MS
        this.nextSeekAt = this.lastSeekAt + FIRST_SEEK_INTERVAL_MS
      }
      return
    }
    this.withinSince = null
    this.overSince ??= now
    if (now - this.overSince < LASTING_MS || now < this.nextCorrectionAt) {
      return
    }
    this.overSince = null
    this.nextCorrectionAt = now + this.intervalMs
    this.isCorrectionUnmeasured = true
    if (drift > 0) {
      this.isSpeedingUp = true
      this.speedup = {
        from: now + this.rateChangeCost * 1000 + SPEEDUP_MEASURE_AFTER_MS,
        drift: null,
      }
      this.input.setSpeed(SPEEDUP)
    } else {
      this.hold(-drift)
    }
  }

  private learn(drift: number): void {
    if (this.lastAction === 'speedup') {
      this.rateChangeCost = Math.min(
        MAX_RATE_CHANGE_COST_SECONDS,
        Math.max(0, this.rateChangeCost + drift),
      )
    } else if (this.lastAction === 'seek') {
      this.seekCost = Math.min(MAX_SEEK_COST_SECONDS, Math.max(0, this.seekCost + drift))
    }
    this.lastAction = null
  }

  private hold(seconds: number): void {
    this.input.pauseVideo()
    this.holdTimerId = setTimeout(() => {
      this.holdTimerId = null
      this.settle()
      this.input.resumeVideo()
    }, seconds * 1000)
  }

  private settle(): void {
    this.settledAt = performance.now() + SETTLE_MS
  }
}
