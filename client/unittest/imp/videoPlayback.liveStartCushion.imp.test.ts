import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Hls from 'hls.js'
import {
  LIVE_START_CUSHION_SECONDS,
  LIVE_START_CUSHION_TIMEOUT_MS,
  whenLiveStartCushioned,
  type LiveStartCushionSource,
} from '@/features/video/playback/playbackLiveStartCushion'

function fakeHls(edge: number | null) {
  const listeners = new Map<string, Set<(event: string, data: unknown) => void>>()
  const hls = {
    latestLevelDetails: edge === null ? null : { edge },
    on: vi.fn((event: string, listener: (event: string, data: unknown) => void) => {
      listeners.set(event, (listeners.get(event) ?? new Set()).add(listener))
    }),
    off: vi.fn((event: string, listener: (event: string, data: unknown) => void) => {
      listeners.get(event)?.delete(listener)
    }),
  }
  const load = (nextEdge: number) => {
    hls.latestLevelDetails = { edge: nextEdge }
    for (const listener of listeners.get(Hls.Events.LEVEL_LOADED) ?? []) {
      listener(Hls.Events.LEVEL_LOADED, { details: { edge: nextEdge } })
    }
  }
  const count = () => [...listeners.values()].reduce((n, set) => n + set.size, 0)

  return { hls: hls as unknown as LiveStartCushionSource, load, count }
}

describe('[AC 3.20] whenLiveStartCushioned', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts at once when the playlist already reaches 6 seconds', () => {
    const { hls, count } = fakeHls(700)
    const ready = vi.fn()
    whenLiveStartCushioned(hls, ready)

    expect(ready).toHaveBeenCalledOnce()
    expect(count()).toBe(0)
  })

  it('waits until the end of the playlist reaches 6 seconds', () => {
    const { hls, load, count } = fakeHls(2.002)
    const ready = vi.fn()
    whenLiveStartCushioned(hls, ready)
    load(4.004)
    expect(ready).not.toHaveBeenCalled()

    load(LIVE_START_CUSHION_SECONDS + 0.006)
    expect(ready).toHaveBeenCalledOnce()
    expect(count()).toBe(0)
    vi.advanceTimersByTime(LIVE_START_CUSHION_TIMEOUT_MS)
    expect(ready).toHaveBeenCalledOnce()
  })

  it('starts after 20 seconds when the playlist does not grow', () => {
    const { hls, count } = fakeHls(null)
    const ready = vi.fn()
    whenLiveStartCushioned(hls, ready)
    vi.advanceTimersByTime(LIVE_START_CUSHION_TIMEOUT_MS - 1)
    expect(ready).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(ready).toHaveBeenCalledOnce()
    expect(count()).toBe(0)
  })

  it('does not start once cancelled', () => {
    const { hls, load, count } = fakeHls(2)
    const ready = vi.fn()
    const cancel = whenLiveStartCushioned(hls, ready)
    cancel()
    load(10)
    vi.advanceTimersByTime(LIVE_START_CUSHION_TIMEOUT_MS)

    expect(ready).not.toHaveBeenCalled()
    expect(count()).toBe(0)
  })
})
