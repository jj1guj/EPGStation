const SETTLE_MS = 1000
const TOLERATED_SECONDS = 0.12
const MAX_HOLD_SECONDS = 3
const MAX_SPEEDUP_SECONDS = 1
const SPEEDUP = 1.08
const FIRST_INTERVAL_MS = 5000
const MAX_INTERVAL_MS = 60_000
const MAX_RATE_CHANGE_COST_SECONDS = 0.6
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
 * All drifts are how far the video is behind the audio, in seconds of real time.
 */
export class DriftCorrector {
  private readonly input: DriftCorrectorInput
  private rateChangeCost = 0.25
  private seekCost = 0.5
  private lastAction: 'speedup' | 'seek' | null = null
  private isSpeedingUp = false
  private holdTimerId: ReturnType<typeof setTimeout> | null = null
  private settledAt = 0
  private intervalMs = FIRST_INTERVAL_MS
  private nextCorrectionAt = 0

  constructor(input: DriftCorrectorInput) {
    this.input = input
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
    this.interrupt()
    this.intervalMs = FIRST_INTERVAL_MS
    this.nextCorrectionAt = 0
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
      return
    }
    this.learn(drift)
    if (Math.abs(drift) <= TOLERATED_SECONDS || now < this.nextCorrectionAt) {
      return
    }
    this.nextCorrectionAt = now + this.intervalMs
    this.intervalMs = Math.min(this.intervalMs * 2, MAX_INTERVAL_MS)
    if (drift > MAX_SPEEDUP_SECONDS || drift < -MAX_HOLD_SECONDS) {
      this.seek()
    } else if (drift > 0) {
      this.isSpeedingUp = true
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
