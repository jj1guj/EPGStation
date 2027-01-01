import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CompanionAudio,
  type CompanionTimeline,
} from '@/features/video/playback/playbackCompanionAudio'
import { DriftCorrector } from '@/features/video/playback/playbackDriftCorrector'

interface FakeMedia extends HTMLMediaElement {
  play: ReturnType<typeof vi.fn<() => Promise<void>>>
  pause: ReturnType<typeof vi.fn<() => void>>
}

function fakeMedia(tag: 'audio' | 'video', state: Record<string, unknown> = {}): FakeMedia {
  const element = document.createElement(tag) as unknown as FakeMedia
  const values: Record<string, unknown> = {
    paused: true,
    ended: false,
    seeking: false,
    readyState: 4,
    currentTime: 0,
    playbackRate: 1,
    muted: false,
    ...state,
  }
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(element, key, { configurable: true, writable: true, value })
  }
  const setPaused = (paused: boolean) => {
    if (element.paused !== paused) {
      ;(element as unknown as { paused: boolean }).paused = paused
      element.dispatchEvent(new Event(paused ? 'pause' : 'play'))
    }
  }
  element.play = vi.fn(async () => {
    setPaused(false)
  })
  element.pause = vi.fn(() => {
    setPaused(true)
  })

  return element
}

function set(element: HTMLMediaElement, values: Record<string, unknown>) {
  Object.assign(element, values)
}

let hidden = false
const disposers: (() => void)[] = []

function setHidden(next: boolean) {
  hidden = next
  document.dispatchEvent(new Event('visibilitychange'))
}

function create({
  timeline = 'same',
  video = fakeMedia('video'),
  audio = fakeMedia('audio'),
  getAudioOffset,
  outputDelay,
}: {
  timeline?: CompanionTimeline
  video?: FakeMedia
  audio?: FakeMedia
  getAudioOffset?: () => number | 'unsupported' | null
  outputDelay?: number
} = {}) {
  const onPlayRejected = vi.fn()
  const onUnavailable = vi.fn()
  const companion = new CompanionAudio({
    video: video as unknown as HTMLVideoElement,
    audio: audio as unknown as HTMLAudioElement,
    timeline,
    getAudioOffset,
    ...(outputDelay === undefined ? {} : { getOutputDelay: () => outputDelay }),
    onPlayRejected,
    onUnavailable,
  })
  disposers.push(() => {
    companion.detach()
  })

  return { companion, video, audio, onPlayRejected, onUnavailable }
}

describe('CompanionAudio', () => {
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

  it('[AC 6.1] mutes the video while attached and hands the mute state back on detach', () => {
    const { companion, video, audio } = create({ video: fakeMedia('video', { muted: false }) })
    expect(video.muted).toBe(true)
    expect(audio.muted).toBe(false)

    companion.sound.muted = true
    expect(audio.muted).toBe(true)
    companion.detach()
    expect(video.muted).toBe(true)
    expect(audio.pause).toHaveBeenCalled()
  })

  it('[AC 6.1] plays both elements, and pauses both', async () => {
    const { companion, video, audio } = create()
    await companion.play()
    expect(audio.paused).toBe(false)
    expect(video.paused).toBe(false)

    companion.pause()
    expect(audio.paused).toBe(true)
    expect(video.paused).toBe(true)
  })

  it('[AC 6.1] starts the audio when autoplay or hls.js starts the video', async () => {
    const { video, audio } = create()
    await video.play()
    expect(audio.paused).toBe(false)
  })

  it('[AC 6.7] pauses the video and reports it when the browser refuses to play the audio', async () => {
    const { companion, video, audio, onPlayRejected } = create()
    audio.play.mockRejectedValue(new DOMException('no gesture', 'NotAllowedError'))
    await expect(companion.play()).rejects.toThrow('no gesture')
    expect(video.paused).toBe(true)
    expect(onPlayRejected).toHaveBeenCalledTimes(1)
  })

  it('[AC 6.7] does not report a play() that a new source interrupted', async () => {
    const { companion, audio, onPlayRejected } = create()
    audio.play.mockRejectedValue(new DOMException('new load', 'AbortError'))
    await expect(companion.play()).rejects.toThrow('new load')
    expect(onPlayRejected).not.toHaveBeenCalled()
  })

  it('[AC 6.3] keeps the audio playing in the background and realigns the video afterwards', async () => {
    const { companion, video, audio } = create()
    await companion.play()
    set(audio, { currentTime: 10 })
    set(video, { currentTime: 10 })

    setHidden(true)
    expect(video.paused).toBe(true)
    expect(audio.paused).toBe(false)

    set(audio, { currentTime: 95 })
    vi.advanceTimersByTime(2000)
    expect(video.paused).toBe(true)
    expect(companion.currentTime).toBe(95)

    setHidden(false)
    // Ahead by the time the seek takes.
    expect(video.currentTime).toBe(95.5)
    expect(video.paused).toBe(false)
  })

  it('[AC 6.3] keeps the video paused when the audio was paused in the background', async () => {
    const { companion, video, audio } = create()
    await companion.play()
    setHidden(true)
    set(audio, { currentTime: 30 })
    audio.pause()
    setHidden(false)
    expect(video.currentTime).toBe(30)

    // iOS itself resumes an interrupted video when the page returns to the foreground.
    await video.play()
    expect(video.paused).toBe(true)
    expect(audio.paused).toBe(true)
  })

  it('[AC 6.3] keeps the video running in the background while in Picture-in-Picture', async () => {
    const { companion, video } = create()
    await companion.play()
    set(video, { webkitPresentationMode: 'picture-in-picture' })
    setHidden(true)
    expect(video.paused).toBe(false)
  })

  describe('[AC 6.4] on a device that freezes the picture on every intervention', () => {
    /** Advances both elements in real time, with the freezes measured on an iPhone. */
    function simulate(
      videoStart: number,
      { rateFreeze = 0.25, seekFreeze = 0.6, rate = 1, ignoresRate = false } = {},
    ) {
      const { companion, video, audio } = create({
        video: fakeMedia('video', { currentTime: videoStart }),
        audio: fakeMedia('audio', { currentTime: 10 }),
      })
      companion.setPlaybackRate(rate)
      const interventions: string[] = []
      let frozenFor = 0
      let { currentTime, playbackRate } = video
      Object.defineProperty(video, 'currentTime', {
        get: () => currentTime,
        set: (value: number) => {
          currentTime = value
          frozenFor = seekFreeze
          interventions.push('seek')
        },
      })
      Object.defineProperty(video, 'playbackRate', {
        get: () => playbackRate,
        set: (value: number) => {
          playbackRate = value
          frozenFor = rateFreeze
          interventions.push('rate')
        },
      })
      video.addEventListener('pause', () => interventions.push('pause'))
      const run = (seconds: number) => {
        for (let step = 0; step < seconds * 100; step += 1) {
          audio.currentTime += 0.01 * audio.playbackRate
          if (frozenFor > 0) {
            frozenFor -= 0.01
          } else if (!video.paused) {
            currentTime += 0.01 * (ignoresRate ? rate : playbackRate)
          }
          vi.advanceTimersByTime(10)
        }
      }
      const drift = () => audio.currentTime - currentTime
      /** The picture moves by itself, as when hls.js reloads it after a quality switch. */
      const shift = (seconds: number) => {
        currentTime += seconds
      }

      return { companion, audio, interventions, run, drift, shift }
    }

    it.each([
      ['0.4 seconds behind', 9.6, ['rate', 'rate']],
      ['0.15 seconds behind', 9.85, ['rate', 'rate']],
      ['0.15 seconds ahead', 10.15, ['pause']],
      ['0.8 seconds ahead', 10.8, ['pause']],
      // The seek leaves 0.1 seconds, as the freeze is not learned yet.
      ['4 seconds behind', 6, ['seek', 'rate', 'rate']],
      ['5 seconds ahead', 15, ['seek', 'rate', 'rate']],
      ['already in sync', 9.93, []],
    ])('aligns a video %s once and then leaves it alone', async (_name, start, expected) => {
      const { companion, interventions, run, drift, audio } = simulate(start)
      await companion.play()
      run(300)
      expect(Math.abs(drift())).toBeLessThanOrEqual(0.1)
      expect(interventions).toEqual(expected)
      expect(audio.playbackRate).toBe(1)
    })

    it('learns the freeze of a slower device instead of correcting on and on', async () => {
      const { companion, interventions, run, drift } = simulate(9.6, { rateFreeze: 0.5 })
      await companion.play()
      run(300)
      expect(Math.abs(drift())).toBeLessThanOrEqual(0.1)
      expect(interventions.length).toBeLessThanOrEqual(4)
    })

    it('keeps the chosen speed', async () => {
      const { companion, interventions, run, drift, audio } = simulate(9.6, { rate: 1.5 })
      await companion.play()
      run(300)
      // In media time: 0.1 seconds of real time at 1.5 times the speed.
      expect(Math.abs(drift())).toBeLessThanOrEqual(0.15)
      expect(interventions).toEqual(['rate', 'rate'])
      expect(audio.playbackRate).toBe(1.5)
      expect(companion.playbackRate).toBe(1.5)
    })

    it('corrects a drift that comes back within 3 seconds', async () => {
      const { companion, interventions, run, drift, shift } = simulate(9.95)
      await companion.play()
      run(30)
      const before = interventions.length
      shift(-0.2)
      run(3.5)
      expect(interventions.length).toBeGreaterThan(before)
      run(5)
      expect(Math.abs(drift())).toBeLessThanOrEqual(0.1)

      run(60)
      const again = interventions.length
      shift(-0.2)
      run(3.5)
      expect(interventions.length).toBeGreaterThan(again)
      run(5)
      expect(Math.abs(drift())).toBeLessThanOrEqual(0.1)
    })

    it('aligns a video whose speed change does not take effect', async () => {
      // iOS sometimes keeps playing at the old speed.
      const { companion, run, drift, audio } = simulate(9.6, { ignoresRate: true })
      await companion.play()
      run(300)
      expect(Math.abs(drift())).toBeLessThanOrEqual(0.1)
      expect(audio.playbackRate).toBe(1)
    })

    it('intervenes ever more rarely when nothing helps', async () => {
      const { companion, interventions, run } = simulate(6, { seekFreeze: 8 })
      await companion.play()
      run(300)
      expect(interventions.length).toBeLessThanOrEqual(10)
    })
  })

  it('[AC 8.6] starts the drift correction over when only the video was reloaded', () => {
    const restart = vi.spyOn(DriftCorrector.prototype, 'restart')
    const { companion } = create()

    companion.restartDriftCorrection()

    expect(restart).toHaveBeenCalledTimes(1)
  })

  it('[AC 8.6] starts the drift correction over when hls.js plays another quality by itself', () => {
    const restart = vi.spyOn(DriftCorrector.prototype, 'restart')
    const { companion } = create()
    companion.pictureSwitched()
    expect(restart).toHaveBeenCalledTimes(1)
  })

  it('[AC 6.4] holds the video while the audio waits for data', async () => {
    const { companion, video, audio } = create()
    await companion.play()
    set(audio, { readyState: 2 })
    vi.advanceTimersByTime(250)
    expect(video.paused).toBe(true)
    expect(audio.paused).toBe(false)

    set(audio, { readyState: 4 })
    vi.advanceTimersByTime(250)
    expect(video.paused).toBe(false)
  })

  it('mirrors a playback speed set on the video element itself', () => {
    const { companion, video, audio } = create()
    set(video, { playbackRate: 2 })
    video.dispatchEvent(new Event('ratechange'))
    expect(audio.playbackRate).toBe(2)
    expect(companion.playbackRate).toBe(2)
  })

  describe('[AC 6.4] a seek while playing', () => {
    /** Plays from 10 seconds and seeks to 60; the video gets its data only when `land` is called. */
    async function seekWhilePlaying(state: { muted?: boolean } = {}) {
      const video = fakeMedia('video', { currentTime: 10 })
      const audio = fakeMedia('audio', { currentTime: 10 })
      const created = create({ video, audio })
      if (state.muted === true) {
        created.companion.sound.muted = true
      }
      await created.companion.play()
      created.companion.seek(60)
      set(video, { readyState: 1, seeking: true })
      const advance = (seconds: number, { moves = true } = {}) => {
        for (let step = 0; step < seconds * 4; step += 1) {
          audio.currentTime += audio.paused ? 0 : 0.25
          if (moves && !video.paused && video.readyState >= 3) {
            video.currentTime += 0.25
          }
          vi.advanceTimersByTime(250)
        }
      }
      const land = () => {
        set(video, { readyState: 4, seeking: false })
      }

      return { ...created, advance, land }
    }

    it('silences the audio until the picture moves at the target, then sounds it at the picture', async () => {
      const { video, audio, advance, land } = await seekWhilePlaying()
      expect(audio.muted).toBe(true)
      advance(2)
      expect(audio.muted).toBe(true)
      land()
      advance(0.25)

      expect(video.paused).toBe(true)
      expect(audio.currentTime).toBe(video.currentTime)
      expect(audio.muted).toBe(true)
      advance(0.25)

      expect(audio.muted).toBe(false)
      expect(video.paused).toBe(false)
    })

    it('keeps the audio silent while it loads the position of the picture', async () => {
      const { audio, advance, land } = await seekWhilePlaying()
      land()
      advance(0.25)
      set(audio, { readyState: 1, seeking: true })
      advance(1)
      expect(audio.muted).toBe(true)

      set(audio, { readyState: 4, seeking: false })
      advance(0.25)
      expect(audio.muted).toBe(false)
    })

    it('sounds the audio after 5 seconds when the picture does not move', async () => {
      const { audio, advance } = await seekWhilePlaying()
      advance(4.75)
      expect(audio.muted).toBe(true)

      advance(0.5)
      expect(audio.muted).toBe(false)
    })

    it('keeps the mute of the user', async () => {
      const { audio, advance, land } = await seekWhilePlaying({ muted: true })
      land()
      advance(2)

      expect(audio.muted).toBe(true)
    })

    it('sounds the audio when the user pauses during the wait', async () => {
      const { companion, audio } = await seekWhilePlaying()
      companion.pause()

      expect(audio.muted).toBe(false)
    })

    describe('[AC 8.6] a fixed quality', () => {
      async function switchQuality() {
        const video = fakeMedia('video', { currentTime: 10 })
        const audio = fakeMedia('audio', { currentTime: 10 })
        const created = create({ video, audio })
        await created.companion.play()
        created.companion.restartDriftCorrection()
        const advance = (seconds: number) => {
          for (let step = 0; step < seconds * 4; step += 1) {
            audio.currentTime += audio.paused ? 0 : 0.25
            video.currentTime += video.paused || video.readyState < 3 ? 0 : 0.25
            vi.advanceTimersByTime(250)
          }
        }
        const lackData = (lacks: boolean) => {
          set(video, { readyState: lacks ? 1 : 4 })
        }

        return { ...created, advance, lackData }
      }

      it('keeps the sound while the video plays what hls.js has loaded', async () => {
        const { audio, advance } = await switchQuality()
        advance(3)

        expect(audio.paused).toBe(false)
        expect(audio.muted).toBe(false)
      })

      it('pauses the audio alone while the video waits for data, and plays it again', async () => {
        const { video, audio, advance, lackData } = await switchQuality()
        advance(1)
        lackData(true)
        advance(1)
        expect(audio.paused).toBe(true)
        expect(video.paused).toBe(false)

        lackData(false)
        advance(0.25)
        expect(audio.paused).toBe(false)
        expect(audio.currentTime - video.currentTime).toBeLessThan(0.3)
      })

      it('plays the audio again after 8 seconds when the video gets no data', async () => {
        const { audio, advance, lackData } = await switchQuality()
        lackData(true)
        advance(7.5)
        expect(audio.paused).toBe(true)

        advance(1)
        expect(audio.paused).toBe(false)
      })

      it('leaves a wait for data after the chosen quality plays to the usual handling', async () => {
        const { companion, audio, advance, lackData } = await switchQuality()
        advance(1)
        companion.videoReloaded()
        lackData(true)
        advance(0.75)
        expect(audio.paused).toBe(false)

        // The usual wait for data has no time limit.
        advance(10)
        expect(audio.paused).toBe(true)
      })

      it('plays the audio again when the page is hidden during the wait', async () => {
        const { video, audio, advance, lackData } = await switchQuality()
        lackData(true)
        advance(1)
        setHidden(true)

        expect(audio.paused).toBe(false)
        expect(video.paused).toBe(true)
      })

      it('plays the audio again for a seek during the wait', async () => {
        const { companion, audio, advance, lackData } = await switchQuality()
        lackData(true)
        advance(1)
        companion.seek(100)

        expect(audio.paused).toBe(false)
        expect(audio.muted).toBe(true)
      })

      it('keeps everything paused for a pause during the wait', async () => {
        const { companion, video, audio, advance, lackData } = await switchQuality()
        lackData(true)
        advance(1)
        companion.pause()
        lackData(false)
        advance(1)

        expect(audio.paused).toBe(true)
        expect(video.paused).toBe(true)
      })
    })

    describe('[AC 6.4] a wait for data of the video', () => {
      async function playing() {
        const video = fakeMedia('video', { currentTime: 10 })
        const audio = fakeMedia('audio', { currentTime: 10 })
        const created = create({ video, audio })
        await created.companion.play()
        const advance = (seconds: number) => {
          for (let step = 0; step < seconds * 4; step += 1) {
            audio.currentTime += audio.paused ? 0 : 0.25
            video.currentTime += video.paused || video.readyState < 3 ? 0 : 0.25
            vi.advanceTimersByTime(250)
          }
        }
        const lackData = (lacks: boolean) => {
          set(video, { readyState: lacks ? 2 : 4 })
        }
        advance(2)

        return { ...created, advance, lackData }
      }

      it('lets the audio play on through a short wait', async () => {
        const { audio, advance, lackData } = await playing()
        lackData(true)
        advance(0.75)
        lackData(false)
        advance(2)

        expect(audio.play).toHaveBeenCalledTimes(1)
        expect(audio.paused).toBe(false)
      })

      it('pauses the audio alone after a second, for as long as the video lacks data', async () => {
        const { video, audio, advance, lackData } = await playing()
        lackData(true)
        advance(1.25)
        expect(audio.paused).toBe(true)
        expect(video.paused).toBe(false)

        advance(30)
        expect(audio.paused).toBe(true)
        expect(video.paused).toBe(false)

        lackData(false)
        advance(0.25)
        expect(audio.paused).toBe(false)
        expect(Math.abs(audio.currentTime - video.currentTime)).toBeLessThan(1.3)
      })

      it('reports the audio paused alone', async () => {
        const { companion, advance, lackData } = await playing()
        expect(companion.isAudioWaitingForVideo).toBe(false)
        lackData(true)
        advance(1.25)

        expect(companion.diagnostics().state).toBe('音声停止')
        expect(companion.isAudioWaitingForVideo).toBe(true)
      })

      it('plays the audio again when the page is hidden', async () => {
        const { video, audio, advance, lackData } = await playing()
        lackData(true)
        advance(1.25)
        setHidden(true)

        expect(audio.paused).toBe(false)
        expect(video.paused).toBe(true)
      })

      it('keeps everything paused for a pause of the user during the wait', async () => {
        const { companion, video, audio, advance, lackData } = await playing()
        lackData(true)
        advance(1.25)
        companion.pause()
        lackData(false)
        advance(1)

        expect(audio.paused).toBe(true)
        expect(video.paused).toBe(true)
      })
    })

    it('does not silence a seek while the picture is not shown', async () => {
      const video = fakeMedia('video', { currentTime: 10 })
      const audio = fakeMedia('audio', { currentTime: 10 })
      const { companion } = create({ video, audio })
      await companion.play()
      setHidden(true)

      companion.seek(60)

      expect(audio.muted).toBe(false)
    })
  })

  describe('[AC 9.4] diagnostics', () => {
    it('reports how far the audio is ahead of the video, and the ready states', async () => {
      const video = fakeMedia('video', { currentTime: 10, readyState: 3 })
      const audio = fakeMedia('audio', { currentTime: 10.35 })
      const { companion } = create({ video, audio })
      await companion.play()
      set(audio, { currentTime: 10.35 })
      set(video, { currentTime: 10 })

      expect(companion.diagnostics()).toEqual({
        drift: expect.closeTo(0.35, 5) as number,
        state: null,
        videoReadyState: 3,
        audioReadyState: 4,
        pictureLag: 0,
        offset: null,
      })
    })

    it('reports the silence after a seek', async () => {
      const { companion } = create()
      await companion.play()
      companion.seek(60)

      expect(companion.diagnostics().state).toBe('無音')
    })

    it('reports the audio paused alone after a quality switch', async () => {
      const video = fakeMedia('video', { currentTime: 10 })
      const { companion } = create({ video })
      await companion.play()
      companion.restartDriftCorrection()
      set(video, { readyState: 1 })
      vi.advanceTimersByTime(250)

      expect(companion.diagnostics().state).toBe('音声停止')
    })
  })

  describe('[AC 6.4] the picture on the screen', () => {
    /** A video that reports its frames like iOS: shown later than its currentTime says. */
    function withFrames(video: FakeMedia) {
      let callback:
        | ((now: number, metadata: { mediaTime: number; expectedDisplayTime: number }) => void)
        | null = null
      Object.assign(video, {
        requestVideoFrameCallback: vi.fn((next: typeof callback) => {
          callback = next
          return 1
        }),
        cancelVideoFrameCallback: vi.fn(),
      })
      return (mediaTime: number, displayInMs = 0) => {
        const now = performance.now()
        callback?.(now, { mediaTime, expectedDisplayTime: now + displayInMs })
      }
    }

    it('measures the drift from the frame on the screen', async () => {
      const video = fakeMedia('video', { currentTime: 10 })
      const audio = fakeMedia('audio', { currentTime: 10 })
      const showFrame = withFrames(video)
      const { companion } = create({ video, audio })
      await companion.play()
      showFrame(9.8)

      expect(companion.diagnostics().drift).toBeCloseTo(0.2)
      expect(companion.diagnostics().pictureLag).toBeCloseTo(0.2)
    })

    it('uses the currentTime without a recent frame', async () => {
      const video = fakeMedia('video', { currentTime: 10 })
      const audio = fakeMedia('audio', { currentTime: 10 })
      const showFrame = withFrames(video)
      const { companion } = create({ video, audio })
      await companion.play()
      showFrame(9.8)
      vi.advanceTimersByTime(600)

      expect(companion.diagnostics().pictureLag).toBe(0)
    })

    it('seeks the video ahead by the lag of the picture', async () => {
      const video = fakeMedia('video', { currentTime: 6 })
      const audio = fakeMedia('audio', { currentTime: 10 })
      const showFrame = withFrames(video)
      const { companion } = create({ video, audio })
      await companion.play()
      for (let step = 0; step < 8; step += 1) {
        showFrame(video.currentTime - 0.3)
        vi.advanceTimersByTime(250)
      }

      expect(video.currentTime).toBeGreaterThan(10.25)
    })
  })

  describe('[AC 6.13] with a delay of the sound output', () => {
    it('keeps the audio ahead of the video by the delay on a seek', () => {
      const { companion, video, audio } = create({ outputDelay: 0.3 })
      companion.seek(42)

      expect(video.currentTime).toBe(42)
      expect(audio.currentTime).toBeCloseTo(42.3)
    })

    it('reports the position where the sound is heard', () => {
      const { companion, video, audio } = create({ outputDelay: 0.3 })
      set(video, { currentTime: 10 })
      set(audio, { currentTime: 10.3 })

      expect(companion.currentTime).toBeCloseTo(10)
      expect(companion.diagnostics().drift).toBeCloseTo(0)
    })

    it('starts a recorded HLS stream with the audio ahead by the delay', async () => {
      const video = fakeMedia('video', { currentTime: 30 })
      const audio = fakeMedia('audio', { currentTime: 0 })
      const { companion } = create({ timeline: 'same-after-start', video, audio, outputDelay: 0.2 })
      await companion.play()
      vi.advanceTimersByTime(250)

      expect(audio.currentTime).toBeCloseTo(30.2)
    })
  })

  it('seeks both elements', () => {
    const { companion, video, audio } = create()
    companion.seek(42)
    expect(video.currentTime).toBe(42)
    expect(audio.currentTime).toBe(42)
  })

  it('[AC 6.5] starts a recorded HLS stream from the video position', async () => {
    const { companion, video, audio } = create({
      timeline: 'same-after-start',
      video: fakeMedia('video', { currentTime: 4 }),
      audio: fakeMedia('audio', { currentTime: 60 }),
    })
    expect(companion.currentTime).toBe(4)
    await companion.play()
    expect(audio.currentTime).toBe(4)

    set(audio, { currentTime: 5 })
    set(video, { currentTime: 5 })
    vi.advanceTimersByTime(500)
    expect(audio.currentTime).toBe(5)
  })

  it('[AC 6.5] waits for both elements before aligning a recorded HLS stream', async () => {
    const { companion, video, audio } = create({
      timeline: 'same-after-start',
      video: fakeMedia('video', { readyState: 0 }),
      audio: fakeMedia('audio', { readyState: 0, currentTime: 60 }),
    })
    await companion.play()
    expect(audio.currentTime).toBe(60)
    set(video, { readyState: 4, currentTime: 3 })
    set(audio, { readyState: 1 })
    vi.advanceTimersByTime(250)
    expect(audio.currentTime).toBe(3)
  })

  describe('[AC 6.5] with a live stream whose audio has its own time', () => {
    /** The audio's time of a moment, minus the video's time of the same moment. */
    const OFFSET = 30

    it('[AC 6.5] starts the sound at the picture, through the matched times', async () => {
      const { companion, audio } = create({
        timeline: 'offset',
        video: fakeMedia('video', { currentTime: 20 }),
        audio: fakeMedia('audio', { currentTime: 80 }),
        getAudioOffset: () => OFFSET,
      })
      expect(companion.currentTime).toBe(20)
      await companion.play()
      expect(audio.currentTime).toBe(20 + OFFSET)

      set(audio, { currentTime: 25 + OFFSET })
      expect(companion.currentTime).toBe(25)
    })

    it('[AC 6.4] lets the sound play on and moves the picture to it', async () => {
      const { companion, video, audio } = create({
        timeline: 'offset',
        video: fakeMedia('video', { currentTime: 20 }),
        audio: fakeMedia('audio', { currentTime: 20 + OFFSET }),
        getAudioOffset: () => OFFSET,
      })
      await companion.play()
      // The picture waited for data for 4 seconds while the sound went on.
      set(audio, { currentTime: 30 + OFFSET })
      set(video, { currentTime: 26 })
      vi.advanceTimersByTime(1500)

      expect(audio.currentTime).toBe(30 + OFFSET)
      expect(video.currentTime).toBeGreaterThan(29.9)
    })

    it('[AC 6.5] seeks the sound to the matching time', () => {
      const { companion, video, audio } = create({
        timeline: 'offset',
        getAudioOffset: () => OFFSET,
      })
      companion.seek(12)
      expect(video.currentTime).toBe(12)
      expect(audio.currentTime).toBe(12 + OFFSET)
    })

    it('[AC 6.5] waits until the times can be matched', async () => {
      let offset: number | null = null
      const { companion, audio } = create({
        timeline: 'offset',
        video: fakeMedia('video', { currentTime: 20 }),
        audio: fakeMedia('audio', { currentTime: 80 }),
        getAudioOffset: () => offset,
      })
      await companion.play()
      vi.advanceTimersByTime(500)
      expect(audio.currentTime).toBe(80)
      expect(companion.currentTime).toBe(20)

      offset = OFFSET
      vi.advanceTimersByTime(250)
      expect(audio.currentTime).toBe(20 + OFFSET)
    })

    it('[AC 6.6] gives up on a stream without dates', () => {
      const { onUnavailable } = create({ timeline: 'offset', getAudioOffset: () => 'unsupported' })
      vi.advanceTimersByTime(250)
      expect(onUnavailable).toHaveBeenCalledWith('timeline')
    })

    it('[AC 6.6] gives up when a playing audio never gets a time that matches', async () => {
      const { companion, onUnavailable } = create({
        timeline: 'offset',
        getAudioOffset: () => null,
      })
      await companion.play()
      vi.advanceTimersByTime(4500)
      expect(onUnavailable).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1000)
      expect(onUnavailable).toHaveBeenCalledWith('timeline')
      expect(onUnavailable).toHaveBeenCalledTimes(1)
    })
  })

  it('[AC 6.6] gives up when the audio fails', () => {
    const { audio, onUnavailable } = create()
    audio.dispatchEvent(new Event('error'))
    expect(onUnavailable).toHaveBeenCalledTimes(1)
  })

  it('stops reacting after detach', async () => {
    const { companion, video, audio, onUnavailable } = create()
    companion.detach()
    audio.play.mockClear()
    await video.play()
    audio.dispatchEvent(new Event('error'))
    vi.advanceTimersByTime(1000)
    expect(audio.play).not.toHaveBeenCalled()
    expect(onUnavailable).not.toHaveBeenCalled()
  })
})

describe('DriftCorrector', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function create() {
    const input = {
      setSpeed: vi.fn(),
      seekVideo: vi.fn(),
      pauseVideo: vi.fn(),
      resumeVideo: vi.fn(),
    }

    return { corrector: new DriftCorrector(input), input }
  }

  /** Measures the same drift for a second, so that a correction by speed or hold may start. */
  function lasting(corrector: DriftCorrector, drift: number) {
    for (let step = 0; step < 4; step += 1) {
      corrector.update(drift)
      vi.advanceTimersByTime(250)
    }
    corrector.update(drift)
  }

  it('[AC 6.4] [AC 8.6] seeks the first drift over 0.25 seconds after a seek or a quality switch', () => {
    const { corrector, input } = create()
    vi.advanceTimersByTime(2000)
    lasting(corrector, 0.5)
    corrector.update(-0.3)
    vi.advanceTimersByTime(1100)

    corrector.restart()
    vi.advanceTimersByTime(1100)
    corrector.update(0.5)

    expect(input.seekVideo).toHaveBeenCalledTimes(1)
    expect(input.setSpeed).toHaveBeenCalledTimes(2)
  })

  it('[AC 6.4] leaves a single measurement over 0.08 seconds alone', () => {
    const { corrector, input } = create()
    vi.advanceTimersByTime(2000)
    corrector.update(0.3)
    vi.advanceTimersByTime(250)
    corrector.update(0.02)
    vi.advanceTimersByTime(250)
    corrector.update(0.3)

    expect(input.setSpeed).not.toHaveBeenCalled()
    expect(input.pauseVideo).not.toHaveBeenCalled()
  })

  it('[AC 6.4] corrects a drift over 0.08 seconds that lasts a second', () => {
    const { corrector, input } = create()
    vi.advanceTimersByTime(2000)
    for (let step = 0; step < 4; step += 1) {
      corrector.update(0.09)
      vi.advanceTimersByTime(250)
    }
    corrector.update(0.09)

    expect(input.setSpeed).toHaveBeenCalledWith(1.15)
  })

  it('[AC 6.4] seeks instead when the faster speed does not take effect', () => {
    const { corrector, input } = create()
    vi.advanceTimersByTime(2000)
    lasting(corrector, 0.5)
    expect(input.setSpeed).toHaveBeenLastCalledWith(1.15)
    for (let step = 0; step < 10; step += 1) {
      vi.advanceTimersByTime(250)
      corrector.update(0.5)
    }
    expect(input.seekVideo).not.toHaveBeenCalled()

    for (let step = 0; step < 4; step += 1) {
      vi.advanceTimersByTime(250)
      corrector.update(0.5)
    }

    expect(input.setSpeed).toHaveBeenLastCalledWith(1)
    expect(input.seekVideo).toHaveBeenCalledTimes(1)
  })

  it('[AC 6.4] keeps the faster speed while it catches up', () => {
    const { corrector, input } = create()
    vi.advanceTimersByTime(2000)
    lasting(corrector, 0.5)
    let drift = 0.5
    for (let step = 0; step < 16; step += 1) {
      vi.advanceTimersByTime(250)
      drift -= 0.15 * 0.25
      corrector.update(drift)
    }

    expect(input.seekVideo).not.toHaveBeenCalled()
    expect(corrector.isCatchingUp).toBe(true)
  })

  it('[AC 6.4] waits at most 10 seconds between corrections that do not help', () => {
    const { corrector, input } = create()
    vi.advanceTimersByTime(2000)
    const times: number[] = []
    input.pauseVideo.mockImplementation(() => {
      times.push(performance.now())
    })
    for (let step = 0; step < 60 * 4; step += 1) {
      corrector.update(-0.3)
      vi.advanceTimersByTime(250)
    }
    const gaps = times.slice(1).map((time, index) => time - times[index])

    expect(Math.max(...gaps)).toBeLessThanOrEqual(10_000 + 1500)
    expect(gaps[gaps.length - 1]).toBeGreaterThanOrEqual(8000)
  })

  it('[AC 6.4] seeks a drift that grows while the video waits for data after a seek', () => {
    const { corrector, input } = create()
    corrector.restart()
    vi.advanceTimersByTime(1100)
    corrector.update(0.05)
    vi.advanceTimersByTime(2000)

    corrector.update(0.5)

    expect(input.seekVideo).toHaveBeenCalledTimes(1)
    expect(input.setSpeed).not.toHaveBeenCalled()
  })

  it('[AC 6.4] corrects by speed again 10 seconds after a seek', () => {
    const { corrector, input } = create()
    corrector.restart()
    vi.advanceTimersByTime(1100)
    corrector.update(0.5)
    vi.advanceTimersByTime(10000)

    lasting(corrector, 0.5)

    expect(input.seekVideo).toHaveBeenCalledTimes(1)
    expect(input.setSpeed).toHaveBeenLastCalledWith(1.15)
  })

  it('[AC 6.4] leaves a drift within 0.25 seconds after starting over to the speed', () => {
    const { corrector, input } = create()
    corrector.restart()
    vi.advanceTimersByTime(1100)

    lasting(corrector, 0.2)

    expect(input.seekVideo).not.toHaveBeenCalled()
    expect(input.setSpeed).toHaveBeenLastCalledWith(1.15)
  })

  it('[AC 6.4] seeks a picture seconds behind without waiting for the interval of the speed corrections', () => {
    const { corrector, input } = create()
    vi.advanceTimersByTime(2000)
    lasting(corrector, 0.5)
    corrector.update(-0.3)
    vi.advanceTimersByTime(1100)

    corrector.update(0.5)
    expect(input.setSpeed).toHaveBeenCalledTimes(2)
    corrector.update(7)

    expect(input.seekVideo).toHaveBeenCalledTimes(1)
  })

  it('[AC 6.4] seeks again only after a growing interval while the seeks do not help', () => {
    const { corrector, input } = create()
    const times: number[] = []
    input.seekVideo.mockImplementation(() => times.push(Date.now()))
    const start = Date.now()
    for (let step = 0; step < 400; step += 1) {
      vi.advanceTimersByTime(250)
      corrector.update(7)
    }

    expect(times.map((time) => Math.round((time - start) / 1000))).toEqual([0, 2, 6, 14, 30, 62])
  })

  it('[AC 6.4] goes back to the short interval once a seek has helped', () => {
    const { corrector, input } = create()
    for (let step = 0; step < 80; step += 1) {
      vi.advanceTimersByTime(250)
      corrector.update(7)
    }
    const seeks = input.seekVideo.mock.calls.length
    vi.advanceTimersByTime(1100)
    lasting(corrector, 0.05)
    vi.advanceTimersByTime(250)
    corrector.update(7)

    expect(input.seekVideo).toHaveBeenCalledTimes(seeks + 1)
  })
})
