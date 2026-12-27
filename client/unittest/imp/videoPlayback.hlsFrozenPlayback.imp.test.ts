import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Hls from 'hls.js'
import { attachHlsRecovery } from '@/features/video/playback/playbackHlsRecovery'

function setup(ranges: [number, number][], currentTime = 10) {
  const video = document.createElement('video')
  const state = { paused: false, seeking: false, currentTime, ranges }
  for (const key of ['paused', 'seeking', 'currentTime'] as const) {
    Object.defineProperty(video, key, {
      get: () => state[key],
      set: (value: never) => {
        state[key] = value
      },
    })
  }
  Object.defineProperty(video, 'buffered', {
    get: () => ({
      length: state.ranges.length,
      start: (index: number) => state.ranges[index]![0],
      end: (index: number) => state.ranges[index]![1],
    }),
  })
  const play = vi.fn(async () => undefined)
  video.play = play
  const hls = new Hls()
  const recoverMediaError = vi.spyOn(hls, 'recoverMediaError').mockReturnValue(undefined)
  const startLoad = vi.spyOn(hls, 'startLoad').mockReturnValue(undefined)
  const stopLoad = vi.spyOn(hls, 'stopLoad').mockReturnValue(undefined)
  const detach = attachHlsRecovery(hls, video)
  const fail = (
    type: string,
    fatal: boolean,
    frag?: { sn: number; start: number; end: number },
  ) => {
    hls.trigger(Hls.Events.ERROR, {
      type,
      details: Hls.ErrorDetails.BUFFER_STALLED_ERROR,
      fatal,
      frag,
      error: new Error('test'),
    } as never)
  }

  return { state, play, recoverMediaError, startLoad, stopLoad, detach, fail }
}

describe('[AC 4.10c] recovery of frozen hls.js playback', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('nudges a position frozen in the middle of data, then rebuilds the media and plays on', () => {
    const { state, play, recoverMediaError } = setup([[0, 22]])
    vi.advanceTimersByTime(3000)
    expect(state.currentTime).toBe(10)
    vi.advanceTimersByTime(1000)
    expect(state.currentTime).toBeCloseTo(10.1)
    expect(recoverMediaError).not.toHaveBeenCalled()
    vi.advanceTimersByTime(5000)
    expect(recoverMediaError).toHaveBeenCalledTimes(1)
    expect(play).toHaveBeenCalledTimes(1)
  })

  it('jumps over a gap in the data', () => {
    const { state } = setup([
      [0, 10.2],
      [12, 22],
    ])
    vi.advanceTimersByTime(4000)
    expect(state.currentTime).toBeCloseTo(12.1)
  })

  it.each([
    ['there is no data to play', [[0, 10.2]] as [number, number][], {}],
    ['playback is paused', [[0, 22]] as [number, number][], { paused: true }],
    ['a seek is running', [[0, 22]] as [number, number][], { seeking: true }],
  ])('waits while %s', (_name, ranges, override) => {
    const { state, recoverMediaError } = setup(ranges)
    Object.assign(state, override)
    vi.advanceTimersByTime(20_000)
    expect(state.currentTime).toBe(10)
    expect(recoverMediaError).not.toHaveBeenCalled()
  })

  it('leaves advancing playback alone', () => {
    const { state, recoverMediaError } = setup([[0, 60]])
    for (let second = 0; second < 20; second += 1) {
      state.currentTime += 1
      vi.advanceTimersByTime(1000)
    }
    expect(state.currentTime).toBe(30)
    expect(recoverMediaError).not.toHaveBeenCalled()
  })

  it('restarts after fatal errors, at most every 5 seconds, and ignores others', () => {
    const { state, startLoad, recoverMediaError, fail } = setup([[0, 10]])
    fail(Hls.ErrorTypes.MEDIA_ERROR, false)
    vi.advanceTimersByTime(1000)
    expect(recoverMediaError).not.toHaveBeenCalled()

    state.paused = true
    fail(Hls.ErrorTypes.MEDIA_ERROR, true)
    vi.advanceTimersByTime(1000)
    expect(recoverMediaError).toHaveBeenCalledTimes(1)

    fail(Hls.ErrorTypes.NETWORK_ERROR, true)
    vi.advanceTimersByTime(4000)
    expect(startLoad).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(startLoad).toHaveBeenCalledTimes(1)
  })

  it('stops loading a broken fragment, plays what is left, and continues behind it', () => {
    const { state, startLoad, stopLoad, recoverMediaError, fail } = setup([[0, 15]])
    const frag = { sn: 5, start: 15, end: 19 }
    fail(Hls.ErrorTypes.MEDIA_ERROR, false, frag)
    fail(Hls.ErrorTypes.MEDIA_ERROR, false, frag)
    expect(stopLoad).not.toHaveBeenCalled()
    fail(Hls.ErrorTypes.MEDIA_ERROR, false, frag)
    fail(Hls.ErrorTypes.MEDIA_ERROR, true, frag)
    expect(stopLoad).toHaveBeenCalled()

    state.currentTime = 13
    vi.advanceTimersByTime(1000)
    expect(state.currentTime).toBe(13)
    expect(startLoad).not.toHaveBeenCalled()

    state.currentTime = 14.5
    vi.advanceTimersByTime(1000)
    expect(state.currentTime).toBeCloseTo(19.1)
    expect(startLoad).toHaveBeenCalledTimes(1)
    expect(recoverMediaError).not.toHaveBeenCalled()
  })

  it('resumes loading in place when the user moved away from the broken fragment', () => {
    const { state, startLoad, fail } = setup([[8, 15]])
    fail(Hls.ErrorTypes.NETWORK_ERROR, true, { sn: 5, start: 15, end: 19 })
    state.currentTime = 2
    vi.advanceTimersByTime(1000)
    expect(state.currentTime).toBe(2)
    expect(startLoad).toHaveBeenCalledWith(2)
  })

  it('stops once detached', () => {
    const { state, detach } = setup([[0, 22]])
    detach()
    vi.advanceTimersByTime(20_000)
    expect(state.currentTime).toBe(10)
  })
})
