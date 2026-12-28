import type { MutableRefObject } from 'react'
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  usePlaybackSeek,
  type ResumeAfterRestart,
} from '@/features/video/playback/hooks/usePlaybackSeek'

function ref<T>(value: T): MutableRefObject<T> {
  return { current: value }
}

function makeVideo({
  currentTime = 0,
  duration = NaN,
}: { currentTime?: number; duration?: number } = {}): HTMLVideoElement {
  const video = document.createElement('video')
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    value: currentTime,
    writable: true,
  })
  Object.defineProperty(video, 'duration', { configurable: true, value: duration })

  return video
}

function setup(
  overrides: {
    videoRef?: MutableRefObject<HTMLVideoElement | null>
  } = {},
) {
  const videoRef = overrides.videoRef ?? ref<HTMLVideoElement | null>(null)
  const isPausedRef = ref(false)
  const resumeAfterRestartRef = ref<ResumeAfterRestart | null>(null)
  const setCurrentTime = vi.fn()
  const restartPlaybackAt = vi.fn()

  const { result } = renderHook(() =>
    usePlaybackSeek({
      kind: 'live',
      videoRef,
      isPausedRef,
      resumeAfterRestartRef,
      currentTime: 0,
      setCurrentTime,
      duration: 100,
      effectiveDuration: 100,
      canSeek: true,
      activeBaseSeekSeconds: 0,
      activePlaybackStartUrl: undefined,
      restartPlaybackAt,
    }),
  )

  return { result, videoRef, setCurrentTime, restartPlaybackAt }
}

describe('usePlaybackSeek seek bar preview/commit contract', () => {
  it('sets current time directly (without touching a video element) when committing a seek without one mounted', () => {
    const { result, setCurrentTime } = setup()
    const input = document.createElement('input')
    result.current.rangeSeekElementRef.current = input
    act(() => {
      result.current.previewSeekBarTime(77)
    })

    act(() => {
      result.current.commitSeekBarTime()
    })

    expect(setCurrentTime).toHaveBeenCalledWith(77)
  })

  it('previews a seek bar time without a mounted range input element', () => {
    const { result, setCurrentTime } = setup()

    act(() => {
      result.current.previewSeekBarTime(15)
    })

    expect(result.current.pendingSeekTime).toBe(15)
    expect(setCurrentTime).toHaveBeenCalledWith(15)
  })

  it('clears the pending seek preview and resets the range input dataset', () => {
    const { result } = setup()
    const input = document.createElement('input')
    result.current.rangeSeekElementRef.current = input

    act(() => {
      result.current.previewSeekBarTime(42)
    })
    expect(result.current.pendingSeekTime).toBe(42)

    act(() => {
      result.current.clearPendingSeek()
    })
    expect(result.current.pendingSeekTime).toBeNull()
  })

  it('clears the pending seek preview even without a mounted range input element', () => {
    const { result } = setup()

    act(() => {
      result.current.clearPendingSeek()
    })

    expect(result.current.pendingSeekTime).toBeNull()
  })

  it('resets the preview to zero when given a non-finite preview time', () => {
    const { result, setCurrentTime } = setup()
    const input = document.createElement('input')
    result.current.rangeSeekElementRef.current = input

    act(() => {
      result.current.previewSeekBarTime(Number.NaN)
    })

    expect(result.current.pendingSeekTime).toBeNull()
    expect(setCurrentTime).toHaveBeenCalledWith(0)
  })

  it('does nothing committing a seek bar time with no pending value and no mounted range input', () => {
    const { result, setCurrentTime } = setup()

    act(() => {
      result.current.commitSeekBarTime()
    })

    expect(setCurrentTime).not.toHaveBeenCalled()
  })

  it('[AC 3.10d] seeks once for a drag whose end is reported by several events', () => {
    const video = makeVideo({ currentTime: 0 })
    const seeks: number[] = []
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      get: () => seeks.at(-1) ?? 0,
      set: (time: number) => seeks.push(time),
    })
    const { result } = setup({ videoRef: ref(video) })
    const input = document.createElement('input')
    input.type = 'range'
    input.value = '21'
    result.current.rangeSeekElementRef.current = input

    act(() => {
      result.current.previewSeekBarTime(33)
    })
    act(() => {
      result.current.commitSeekBarTime()
      result.current.commitSeekBarTime()
    })
    act(() => {
      result.current.commitSeekBarTime()
    })

    expect(seeks).toEqual([33])
  })
})
