import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  INITIAL_COMPANION_LEADS,
  readCompanionLeads,
  RecordedCompanionAudio,
  saveCompanionLeads,
  type CompanionLeads,
} from '@/features/video/playback/playbackRecordedCompanionAudio'

const STEP_MS = 10
const LOADED_SECONDS = 60

/** A media element that plays on the fake clock and needs time for what an iPhone needs time for. */
class FakeMedia {
  readonly element: HTMLMediaElement
  readonly play = vi.fn(() => {
    this.setPaused(false)
    return Promise.resolve()
  })
  readonly pause = vi.fn(() => {
    this.setPaused(true)
  })
  /** Every position the code under test sent the element to. */
  readonly seeks: number[] = []
  readonly state = { paused: true, ended: false, readyState: 4, playbackRate: 1, muted: false }
  /** Seconds a seek and a start take. */
  delays = { seek: 0, start: 0 }
  /** Seconds a seek takes to a place that is not loaded; the rest is loaded from there on. */
  unloadedSeek: number | null = null
  private loadedFrom = 0
  /** Added to the reported time for a while after a seek, then dropped. */
  reportedShift = { seconds: 0, forMs: 0 }
  position: number
  private blockedMs = 0
  private shiftMs = 0
  private isSeeking = false
  private frameCallbacks = new Map<number, VideoFrameRequestCallback>()
  private nextFrameId = 1

  constructor(tag: 'audio' | 'video', position = 0, state: Partial<FakeMedia['state']> = {}) {
    this.element = document.createElement(tag)
    this.position = position
    Object.assign(this.state, state)
    const define = (key: string, descriptor: PropertyDescriptor) =>
      Object.defineProperty(this.element, key, { configurable: true, ...descriptor })
    for (const key of Object.keys(this.state) as (keyof FakeMedia['state'])[]) {
      define(key, {
        get: () => this.state[key],
        set: (value: never) => {
          this.state[key] = value
        },
      })
    }
    define('buffered', {
      get: () => ({
        length: 1,
        start: () => (this.unloadedSeek === null ? 0 : this.loadedFrom),
        end: () => (this.unloadedSeek === null ? Infinity : this.loadedFrom + LOADED_SECONDS),
      }),
    })
    define('seeking', { get: () => this.isSeeking })
    define('currentTime', {
      get: () => this.position + (this.shiftMs > 0 ? this.reportedShift.seconds : 0),
      set: (value: number) => {
        this.seeks.push(value)
        this.position = value
        const isLoaded = value >= this.loadedFrom && value <= this.loadedFrom + LOADED_SECONDS
        const isSlow = this.unloadedSeek !== null && !isLoaded
        this.loadedFrom = isSlow ? value - 1 : this.loadedFrom
        this.blockedMs = (isSlow ? (this.unloadedSeek ?? 0) : this.delays.seek) * 1000
        this.isSeeking = this.blockedMs > 0
        this.shiftMs = this.reportedShift.forMs
      },
    })
    define('play', { value: this.play })
    define('pause', { value: this.pause })
    if (tag === 'video') {
      define('requestVideoFrameCallback', {
        value: (callback: VideoFrameRequestCallback) => {
          this.frameCallbacks.set(this.nextFrameId, callback)
          return this.nextFrameId++
        },
      })
      define('cancelVideoFrameCallback', {
        value: (id: number) => this.frameCallbacks.delete(id),
      })
    }
  }

  get pendingFrameCallbacks() {
    return this.frameCallbacks.size
  }

  emit(type: string) {
    this.element.dispatchEvent(new Event(type))
  }

  setPaused(paused: boolean) {
    if (this.state.paused !== paused) {
      this.state.paused = paused
      this.blockedMs = Math.max(this.blockedMs, paused ? 0 : this.delays.start * 1000)
      this.emit(paused ? 'pause' : 'play')
    }
  }

  advance(ms: number) {
    this.shiftMs -= ms
    if (this.blockedMs > 0) {
      this.blockedMs -= ms
      if (this.blockedMs > 0) {
        return
      }
      this.isSeeking = false
    }
    if (!this.state.paused && this.state.readyState >= 3) {
      this.position += (ms / 1000) * this.state.playbackRate
      const callbacks = [...this.frameCallbacks.values()]
      this.frameCallbacks.clear()
      callbacks.forEach((callback) => {
        callback(0, { mediaTime: this.position } as VideoFrameCallbackMetadata)
      })
    }
  }
}

let hidden = false
const disposers: (() => void)[] = []

function setHidden(next: boolean) {
  hidden = next
  document.dispatchEvent(new Event('visibilitychange'))
}

function create({
  video = new FakeMedia('video'),
  audio = new FakeMedia('audio'),
  leads = { audioSeek: 0, videoSeek: 0, videoStart: 0 } as CompanionLeads,
  getAudioOffset = undefined as (() => number | 'unsupported' | null) | undefined,
} = {}) {
  const onPlayRejected = vi.fn()
  const onUnavailable = vi.fn()
  const onWaitingChange = vi.fn()
  const companion = new RecordedCompanionAudio({
    video: video.element as HTMLVideoElement,
    audio: audio.element as HTMLAudioElement,
    leads,
    ...(getAudioOffset !== undefined && { getAudioOffset }),
    onPlayRejected,
    onUnavailable,
    onWaitingChange,
  })
  disposers.push(() => {
    companion.detach()
  })
  const run = (seconds: number) => {
    for (let elapsed = 0; elapsed < seconds * 1000; elapsed += STEP_MS) {
      video.advance(STEP_MS)
      audio.advance(STEP_MS)
      vi.advanceTimersByTime(STEP_MS)
    }
  }
  /** How far the picture is ahead of the sound. */
  const drift = () => video.position - audio.position
  const start = async (seconds = 10) => {
    await companion.play()
    run(seconds)
    video.seeks.length = 0
    audio.seeks.length = 0
  }

  return {
    companion,
    video,
    audio,
    leads,
    onPlayRejected,
    onUnavailable,
    onWaitingChange,
    run,
    drift,
    start,
  }
}

/** The delays measured on an iPhone. */
function iphone(position = 0) {
  const video = new FakeMedia('video', position)
  const audio = new FakeMedia('audio')
  video.delays = { seek: 0.2, start: 0.05 }
  audio.delays = { seek: 0.25, start: 0.1 }
  audio.reportedShift = { seconds: 0.17, forMs: 1500 }
  return { video, audio, leads: { ...INITIAL_COMPANION_LEADS } }
}

describe('companion leads', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('[AC 6.9] keeps what was learned for the next run, except values out of range', () => {
    expect(readCompanionLeads('recorded')).toEqual(INITIAL_COMPANION_LEADS)
    saveCompanionLeads('recorded', { audioSeek: 0.1, videoSeek: 9, videoStart: -0.05 })
    expect(readCompanionLeads('recorded')).toEqual({
      ...INITIAL_COMPANION_LEADS,
      audioSeek: 0.1,
      videoStart: -0.05,
    })
  })

  it('[AC 6.9] keeps live streams and recordings apart', () => {
    const learned = { audioSeek: 0.7, videoSeek: 0.1, videoStart: 0 }
    saveCompanionLeads('live', learned)
    expect(readCompanionLeads('live')).toEqual(learned)
    expect(readCompanionLeads('recorded')).toEqual(INITIAL_COMPANION_LEADS)
  })

  it('[AC 6.9] falls back to the initial values when the storage is broken or refused', () => {
    localStorage.setItem('CompanionAudioLeads', '{')
    expect(readCompanionLeads('recorded')).toEqual(INITIAL_COMPANION_LEADS)
    localStorage.setItem('CompanionAudioLeads', 'null')
    expect(readCompanionLeads('recorded')).toEqual(INITIAL_COMPANION_LEADS)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('', 'QuotaExceededError')
    })
    expect(() => {
      saveCompanionLeads('recorded', INITIAL_COMPANION_LEADS)
    }).not.toThrow()
  })
})

describe('RecordedCompanionAudio', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    hidden = false
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  })

  afterEach(() => {
    disposers.splice(0).forEach((dispose) => {
      dispose()
    })
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('start and pause', () => {
    it('[AC 6.4] shows the first picture until the sound has reached it', async () => {
      const { companion, video, audio, run, drift } = create({
        video: new FakeMedia('video', 5),
      })
      await companion.play()
      expect(audio.state.muted).toBe(true)
      run(0.1)
      expect(video.state.paused).toBe(true)
      expect(audio.state.muted).toBe(false)
      expect(audio.seeks[0]).toBeCloseTo(4.61, 1)
      run(0.5)
      expect(video.state.paused).toBe(false)
      expect(Math.abs(drift())).toBeLessThan(0.05)
    })

    it('[AC 6.4] keeps the picture until the audio has data', async () => {
      const audio = new FakeMedia('audio', 0, { readyState: 0 })
      const { companion, video, run } = create({ audio })
      await companion.play()
      run(3)
      expect(video.state.paused).toBe(true)
      expect(audio.seeks).toEqual([])
      audio.state.readyState = 4
      run(1)
      expect(video.state.paused).toBe(false)
      expect(audio.state.muted).toBe(false)
    })

    it('[AC 6.4] silences the audio only once it can play', async () => {
      const audio = new FakeMedia('audio', 0, { readyState: 1 })
      const { companion } = create({ audio })
      await companion.play()
      expect(audio.state.muted).toBe(false)
      audio.state.readyState = 4
      audio.emit('canplay')
      expect(audio.state.muted).toBe(true)
    })

    it('[AC 6.6] gives up on an audio that does not get ready, later after a restart', async () => {
      const audio = new FakeMedia('audio', 0, { readyState: 1 })
      const { companion, onUnavailable, run } = create({ audio })
      await companion.play()
      run(4.9)
      expect(onUnavailable).not.toHaveBeenCalled()
      run(0.5)
      expect(onUnavailable).toHaveBeenCalledOnce()

      companion.restart()
      run(7.8)
      expect(onUnavailable).toHaveBeenCalledOnce()
      run(0.5)
      expect(onUnavailable).toHaveBeenCalledTimes(2)
    })

    it('[AC 6.6] runs the picture with the source that replaced the first', async () => {
      const audio = new FakeMedia('audio', 0, { readyState: 1 })
      const { companion, video, onUnavailable, run, drift } = create({ audio })
      onUnavailable.mockImplementation(() => {
        companion.restart()
      })
      await companion.play()
      run(6)
      audio.state.readyState = 4
      run(2)
      expect(video.state.paused).toBe(false)
      expect(audio.state.muted).toBe(false)
      expect(Math.abs(drift())).toBeLessThan(0.1)
    })

    it('[AC 6.1] starts the audio when autoplay or hls.js starts the video', async () => {
      const { video, audio } = create()
      await video.play()
      expect(audio.state.paused).toBe(false)
    })

    it('[AC 6.4] resumes from where the sound stopped, without a seek', async () => {
      const { companion, video, audio, run, drift, start } = create()
      await start()
      companion.pause()
      expect(audio.state.paused).toBe(true)
      expect(video.state.paused).toBe(true)
      const position = audio.position
      expect(companion.currentTime).toBeCloseTo(position)

      await companion.play()
      run(1)
      expect(audio.seeks).toEqual([])
      expect(audio.position).toBeGreaterThan(position + 0.9)
      expect(Math.abs(drift())).toBeLessThan(0.1)
    })

    it('starts over when it is played again after the end', async () => {
      const { companion, video, audio, run, start } = create()
      await start()
      audio.state.ended = true
      audio.pause()
      const played = companion.play()
      audio.state.ended = false
      await played
      run(1)
      expect(video.seeks).toEqual([0])
      expect(audio.seeks[0]).toBe(0)
      expect(video.position).toBeLessThan(1)
    })

    it('stops when the video ended while the sound was waiting for it', async () => {
      const { companion, video, audio, run, start } = create()
      await start()
      companion.seek(99)
      Object.assign(video.state, { ended: true, readyState: 2 })
      run(0.1)
      expect(audio.state.paused).toBe(true)
    })

    it('[AC 6.2] follows a pause and a resume made by the system', async () => {
      const { companion, video, audio, run, start } = create()
      await start()
      audio.setPaused(true)
      expect(video.state.paused).toBe(true)
      audio.setPaused(false)
      run(1)
      expect(video.state.paused).toBe(false)
      expect(audio.state.muted).toBe(false)
      await companion.play()
    })

    it('[AC 6.7] asks for permission with an audible element, then reports a refusal', async () => {
      const { companion, video, audio, onPlayRejected } = create()
      let mutedAtPlay: boolean | null = null
      audio.play.mockImplementation(() => {
        mutedAtPlay = audio.state.muted
        return Promise.reject(new DOMException('no gesture', 'NotAllowedError'))
      })
      await expect(companion.play()).rejects.toThrow('no gesture')
      expect(mutedAtPlay).toBe(false)
      expect(video.state.paused).toBe(true)
      expect(onPlayRejected).toHaveBeenCalledTimes(1)
    })

    it.each(['AbortError', 'NotSupportedError'])(
      '[AC 6.7] does not take a %s for a refusal',
      async (name) => {
        const { companion, audio, onPlayRejected } = create()
        audio.play.mockRejectedValue(new DOMException('new load', name))
        await expect(companion.play()).rejects.toThrow('new load')
        expect(onPlayRejected).not.toHaveBeenCalled()
      },
    )
  })

  describe('[AC 6.2] mute', () => {
    it('takes over the mute state of the video and hands it back', () => {
      const { companion, video, audio } = create({
        video: new FakeMedia('video', 0, { muted: true }),
      })
      expect(companion.muted).toBe(true)
      companion.muted = false
      expect(audio.state.muted).toBe(false)
      expect(video.state.muted).toBe(true)
      companion.detach()
      expect(video.state.muted).toBe(false)
    })

    it('does not report the silence during an alignment, and keeps a mute through it', async () => {
      const { companion, audio, run, start } = create()
      await start()
      companion.seek(40)
      expect(audio.state.muted).toBe(true)
      expect(companion.muted).toBe(false)
      companion.muted = true
      run(1)
      expect(audio.state.muted).toBe(true)
      companion.muted = false
      expect(audio.state.muted).toBe(false)
    })

    it('passes the volume on', () => {
      const { companion, audio } = create()
      companion.volume = 0.5
      expect(audio.element.volume).toBe(0.5)
      expect(companion.volume).toBe(0.5)
    })
  })

  describe('[AC 6.4] with the delays of an iPhone', () => {
    it('aligns the start, and the seeks after it, without touching the running video', async () => {
      const { video, audio, leads } = iphone()
      const { companion, run, drift } = create({ video, audio, leads })
      await companion.play()
      run(10)
      expect(Math.abs(drift())).toBeLessThan(0.15)
      expect(video.seeks).toEqual([])
      expect(audio.seeks).toHaveLength(1)

      for (const target of [60, 30, 90]) {
        audio.seeks.length = 0
        video.seeks.length = 0
        companion.seek(target)
        run(10)
        expect(video.seeks).toEqual([target])
        // One to load the sound, one to join the picture, and at first one to correct the lead.
        expect(audio.seeks.length).toBeLessThanOrEqual(target === 60 ? 3 : 2)
        expect(Math.abs(drift())).toBeLessThan(0.1)
      }
      expect(video.state.playbackRate).toBe(1)
      expect(audio.state.playbackRate).toBe(1)
    })

    it('keeps the chosen speed', async () => {
      const { video, audio, leads } = iphone()
      const { companion, run, drift } = create({ video, audio, leads })
      companion.setPlaybackRate(1.5)
      await companion.play()
      run(10)
      companion.seek(60)
      run(10)
      expect(Math.abs(drift())).toBeLessThan(0.23)
      expect([video, audio].map((media) => media.state.playbackRate)).toEqual([1.5, 1.5])
      expect(companion.playbackRate).toBe(1.5)
    })

    it('[AC 6.3] brings the picture back to the sound after the background', async () => {
      const { video, audio, leads } = iphone()
      const { run, drift, start } = create({ video, audio, leads })
      await start()
      setHidden(true)
      run(20)
      setHidden(false)
      run(5)
      expect(video.seeks).toHaveLength(1)
      expect(audio.seeks).toEqual([])
      expect(Math.abs(drift())).toBeLessThan(0.15)
    })
  })

  describe('[AC 6.4] when data is missing', () => {
    it.each([0.6, 1, 2, 4])(
      '[AC 6.9] is in time from the first sound after a seek to a place that takes %s s to load',
      async (seconds) => {
        const media = iphone()
        media.audio.unloadedSeek = seconds
        const { companion, audio, drift, run, start } = create(media)
        await start()
        for (const target of [600, 1200, 300]) {
          companion.seek(target)
          let worst = 0
          let silentFor = 0
          for (let elapsed = 0; elapsed < 15; elapsed += 0.05) {
            run(0.05)
            if (audio.state.muted) {
              silentFor += 0.05
            } else if (!audio.element.seeking) {
              worst = Math.max(worst, Math.abs(drift()))
            }
          }
          expect(worst).toBeLessThan(0.25)
          expect(silentFor).toBeLessThan(seconds + 1)
        }
      },
    )

    it('stays silent until the video runs, and does not learn from the stall', async () => {
      const { companion, video, audio, leads, run, drift, start } = create()
      await start()
      companion.seek(100)
      video.state.readyState = 2
      run(8)
      expect(audio.state.muted).toBe(true)
      expect(companion.currentTime).toBe(100)
      video.state.readyState = 4
      run(0.3)
      expect(audio.state.muted).toBe(false)
      expect(Math.abs(drift())).toBeLessThan(0.05)
      run(5)
      expect(Math.abs(leads.audioSeek)).toBeLessThan(0.05)
    })

    it('goes silent when the running video runs out of data', async () => {
      const { video, audio, run, drift, start } = create()
      await start()
      video.state.readyState = 2
      video.emit('waiting')
      run(3)
      expect(audio.state.muted).toBe(true)
      video.state.readyState = 4
      run(1)
      expect(audio.state.muted).toBe(false)
      expect(Math.abs(drift())).toBeLessThan(0.05)
    })

    it('[AC 6.9] goes silent when the video stands still without saying so', async () => {
      const { video, audio, run, drift, start } = create()
      await start()
      const stoppedAt = audio.position
      video.state.readyState = 2
      run(0.4)
      expect(audio.state.muted).toBe(true)
      expect(audio.position - stoppedAt).toBeLessThan(0.45)
      run(10)
      expect(audio.seeks).toEqual([])
      video.state.readyState = 4
      run(1)
      expect(audio.state.muted).toBe(false)
      expect(audio.seeks).toHaveLength(1)
      expect(Math.abs(drift())).toBeLessThan(0.05)
    })

    it('[AC 6.9] keeps the sound through the short stop of a video that has data', async () => {
      const { video, audio, start, run } = create()
      await start()
      video.delays.start = 0.5
      video.state.paused = true
      video.setPaused(false)
      run(2)
      expect(audio.state.muted).toBe(false)
      expect(audio.seeks).toEqual([])
    })

    it('[AC 6.11] reports a picture that stands still, until it runs', async () => {
      const { companion, video, onWaitingChange, run, start } = create()
      await start()
      expect(onWaitingChange).not.toHaveBeenCalled()
      companion.seek(100)
      video.state.readyState = 2
      run(0.6)
      expect(onWaitingChange).not.toHaveBeenCalled()
      run(0.4)
      expect(onWaitingChange.mock.calls).toEqual([[true]])
      video.state.readyState = 4
      run(0.3)
      expect(onWaitingChange.mock.calls).toEqual([[true], [false]])
    })

    it('ignores the waiting that belongs to a seek', async () => {
      const { companion, video, run, start } = create()
      video.delays.seek = 0.5
      await start()
      companion.seek(50)
      video.emit('waiting')
      run(1)
      expect(video.seeks).toEqual([50])
    })

    it('does not learn a lead from a drift that no seek explains', async () => {
      const { audio, companion, leads, run, drift, start } = create()
      await start()
      companion.seek(50)
      run(1)
      audio.position -= 3
      run(3)
      expect(leads.audioSeek).toBeCloseTo(0)
      expect(Math.abs(drift())).toBeLessThan(0.05)
    })

    it('realigns after the audio alone stalled, ever more rarely', async () => {
      const { audio, run, drift, start } = create()
      await start()
      audio.position -= 1
      run(2)
      expect(audio.seeks).toEqual([])
      run(3)
      expect(audio.seeks).toHaveLength(1)
      expect(Math.abs(drift())).toBeLessThan(0.05)

      audio.seeks.length = 0
      for (let second = 0; second < 300; second += 1) {
        audio.position -= 0.5
        run(1)
      }
      expect(audio.seeks.length).toBeLessThan(40)
    })
  })

  describe('[AC 6.9] seeks in quick succession', () => {
    it('makes the first at once and the rest one seek to the last position', async () => {
      const { companion, video, audio, run, start } = create()
      await start()
      for (const target of [20, 30, 40, 50]) {
        companion.seek(target)
        expect(companion.currentTime).toBe(target)
        run(0.2)
      }
      expect(video.seeks).toEqual([20])
      run(1)
      expect(video.seeks).toEqual([20, 50])
      expect(audio.state.muted).toBe(false)
      expect(companion.currentTime).toBeGreaterThan(50)
    })

    it('does not start a seek while the last one is loading', async () => {
      const { companion, video, run, start } = create()
      await start()
      video.delays.seek = 3
      companion.seek(20)
      run(1)
      companion.seek(60)
      run(1.5)
      expect(video.seeks).toEqual([20])
      run(1)
      expect(video.seeks).toEqual([20, 60])
    })

    it('gives up waiting for a seek that never ends', async () => {
      const { companion, video, run, start } = create()
      await start()
      video.delays.seek = 100
      companion.seek(20)
      run(1)
      companion.seek(60)
      run(4.5)
      expect(video.seeks).toEqual([20])
      run(1)
      expect(video.seeks).toEqual([20, 60])
    })

    it('starts the video of a seek made while it was held', async () => {
      const { companion, video, run } = create()
      await companion.play()
      run(0.1)
      expect(video.state.paused).toBe(true)
      companion.seek(20)
      run(1)
      expect(video.state.paused).toBe(false)
      expect(video.position).toBeGreaterThan(20.5)
    })

    it('seeks at once while paused, and applies what was collected on a pause', async () => {
      const { companion, video, audio, run, start } = create()
      await start()
      companion.seek(20)
      companion.seek(30)
      companion.pause()
      expect(video.seeks).toEqual([20, 30])
      companion.seek(40)
      companion.seek(50)
      expect(video.seeks).toEqual([20, 30, 40, 50])
      expect(companion.currentTime).toBe(50)
      await companion.play()
      run(1)
      expect(audio.position).toBeGreaterThan(50)
    })
  })

  describe('[AC 6.3] in the background', () => {
    it('plays the audio on and leaves the video paused', async () => {
      const { companion, video, audio, run, start } = create()
      await start()
      setHidden(true)
      expect(video.state.paused).toBe(true)
      const position = audio.position
      run(30)
      expect(video.state.paused).toBe(true)
      expect(audio.position).toBeCloseTo(position + 30)
      expect(companion.currentTime).toBeCloseTo(audio.position)
      setHidden(false)
      expect(video.position).toBeCloseTo(audio.position)
      expect(video.state.paused).toBe(false)
    })

    it.each([
      ['the page is hidden', () => setHidden(true)],
      ['iOS stops the video first', undefined],
    ])('sounds at once at the seek target when %s during a seek', async (_name, hide) => {
      const { companion, video, audio, run, start } = create()
      await start()
      video.delays.seek = 3
      companion.seek(20)
      companion.seek(70)
      if (hide === undefined) {
        video.setPaused(true)
      } else {
        hide()
      }
      expect(audio.state.muted).toBe(false)
      expect(audio.position).toBe(70)
      setHidden(true)
      run(2)
      expect(audio.position).toBeCloseTo(72)
    })

    it('starts the video again when it was stopped but the page stayed visible', async () => {
      const { video, audio, run, drift, start } = create()
      await start()
      video.setPaused(true)
      run(0.5)
      expect(video.state.paused).toBe(true)
      expect(audio.state.muted).toBe(false)
      run(2)
      expect(video.state.paused).toBe(false)
      expect(Math.abs(drift())).toBeLessThan(0.1)
    })

    it('seeks and resumes the audio alone from the lock screen', async () => {
      const { companion, video, audio, run, start } = create()
      await start()
      setHidden(true)
      companion.seek(50)
      companion.seek(60)
      expect(audio.position).toBe(60)
      expect(video.seeks).toEqual([])
      companion.pause()
      await companion.play()
      run(5)
      expect(audio.position).toBeCloseTo(65)
      expect(audio.state.muted).toBe(false)
      expect(video.state.paused).toBe(true)
    })

    it('keeps the video paused when the audio was paused in the background', async () => {
      const { companion, video, audio, run, start } = create()
      await start()
      setHidden(true)
      run(20)
      companion.pause()
      setHidden(false)
      expect(video.position).toBe(audio.position)

      // iOS itself resumes an interrupted video when the page returns to the foreground.
      await video.play()
      expect(video.state.paused).toBe(true)
      expect(audio.state.paused).toBe(true)
    })

    it('keeps the video running while in Picture-in-Picture, and leaves it afterwards', async () => {
      const { video, run, start } = create()
      await start()
      Object.assign(video.element, { webkitPresentationMode: 'picture-in-picture' })
      setHidden(true)
      run(1)
      expect(video.state.paused).toBe(false)
      Object.assign(video.element, { webkitPresentationMode: 'inline' })
      run(0.1)
      expect(video.state.paused).toBe(true)
    })
  })

  describe('[AC 6.5] with a live stream whose audio has its own time', () => {
    const OFFSET = -6

    it('moves the sound to the picture, which is left alone', async () => {
      const { video, audio, leads } = iphone(20)
      // The browser joins the shorter segments of the sound 3 seconds later.
      audio.position = 20 + OFFSET + 3
      const { companion, run, drift } = create({
        video,
        audio,
        leads,
        getAudioOffset: () => OFFSET,
      })
      await companion.play()
      run(10)
      expect(Math.abs(drift() + OFFSET)).toBeLessThan(0.15)
      expect(video.seeks).toEqual([])
      expect(companion.currentTime).toBeCloseTo(audio.position - OFFSET, 5)

      companion.seek(12)
      run(10)
      expect(Math.abs(drift() + OFFSET)).toBeLessThan(0.15)
      expect(video.seeks).toEqual([12])
    })

    it('keeps the picture until the times can be matched', async () => {
      let offset: number | null = null
      const { companion, video, audio, run, drift } = create({
        video: new FakeMedia('video', 20),
        getAudioOffset: () => offset,
      })
      await companion.play()
      run(1)
      expect(video.state.paused).toBe(true)
      expect(audio.seeks).toEqual([])

      offset = OFFSET
      run(2)
      expect(video.state.paused).toBe(false)
      expect(drift() + OFFSET).toBeCloseTo(0, 1)
    })

    it('[AC 6.6] gives up on a stream without dates', () => {
      const { onUnavailable, run } = create({ getAudioOffset: () => 'unsupported' })
      run(0.1)
      expect(onUnavailable).toHaveBeenCalledWith('timeline')
    })

    it('[AC 6.6] gives up when a playing audio never gets a time that matches', async () => {
      const { companion, onUnavailable, run } = create({
        video: new FakeMedia('video', 20),
        getAudioOffset: () => null,
      })
      await companion.play()
      run(4.5)
      expect(onUnavailable).not.toHaveBeenCalled()
      run(1)
      expect(onUnavailable).toHaveBeenCalledWith('timeline')
    })

    it('[AC 6.9] measures soon after a change of quality has stopped the picture', async () => {
      const { audio, video, run, start, drift } = create({ getAudioOffset: () => OFFSET })
      await start()
      const position = video.position
      run(0.4)
      video.position = position
      video.emit('resize')
      run(2)
      expect(audio.seeks).toHaveLength(1)
      expect(Math.abs(drift() + OFFSET)).toBeLessThan(0.05)

      video.emit('resize')
      run(5)
      expect(audio.seeks).toHaveLength(1)
    })
  })

  it('mirrors a playback speed set on the video element itself', () => {
    const { companion, video, audio } = create()
    video.state.playbackRate = 2
    video.emit('ratechange')
    expect(audio.state.playbackRate).toBe(2)
    expect(companion.playbackRate).toBe(2)
  })

  it('works without requestVideoFrameCallback', async () => {
    const video = new FakeMedia('video')
    Reflect.deleteProperty(video.element, 'requestVideoFrameCallback')
    const { companion, audio, run, drift } = create({ video })
    await companion.play()
    run(1)
    companion.seek(30)
    run(1)
    expect(audio.state.muted).toBe(false)
    expect(Math.abs(drift())).toBeLessThan(0.05)
  })

  it('[AC 6.6] reports a failure of the audio, and starts over with a new source', async () => {
    const { companion, video, audio, onUnavailable, run, drift, start } = create()
    await start()
    audio.emit('error')
    expect(onUnavailable).toHaveBeenCalledTimes(1)
    audio.state.paused = true
    audio.position = 0
    companion.restart()
    run(1)
    expect(audio.state.muted).toBe(false)
    expect(video.state.paused).toBe(false)
    expect(Math.abs(drift())).toBeLessThan(0.05)
  })

  it('stops reacting after detach', async () => {
    const { companion, video, audio, onUnavailable, run } = create()
    companion.detach()
    companion.detach()
    expect(video.pendingFrameCallbacks).toBe(0)
    audio.play.mockClear()
    await video.play()
    audio.emit('error')
    run(1)
    expect(audio.play).not.toHaveBeenCalled()
    expect(onUnavailable).not.toHaveBeenCalled()
  })
})
