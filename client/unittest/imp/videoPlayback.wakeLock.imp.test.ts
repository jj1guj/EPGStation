import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePlaybackWakeLock } from '@/features/video/playback/hooks/usePlaybackWakeLock'

describe('usePlaybackWakeLock', () => {
  let hidden = false
  const locks: { released: boolean; release: () => Promise<void> }[] = []
  const request = vi.fn(() => {
    const lock = {
      released: false,
      release: () => {
        lock.released = true
        return Promise.resolve()
      },
    }
    locks.push(lock)
    return Promise.resolve(lock)
  })
  const emit = (type: string) =>
    act(async () => {
      document.dispatchEvent(new Event(type))
      await Promise.resolve()
    })
  const render = async (enabled = true) => {
    const view = renderHook((isEnabled: boolean) => usePlaybackWakeLock(isEnabled), {
      initialProps: enabled,
    })
    await act(() => Promise.resolve())
    return view
  }

  beforeEach(() => {
    hidden = false
    locks.length = 0
    request.mockClear()
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    Reflect.deleteProperty(navigator, 'wakeLock')
  })

  it('[AC 6.12] holds one lock while playing and releases it on a pause', async () => {
    const { rerender } = await render()
    await emit('pointerup')
    expect(request).toHaveBeenCalledTimes(1)
    rerender(false)
    expect(locks[0]?.released).toBe(true)
  })

  it('[AC 6.12] takes a new lock when the page is visible again', async () => {
    await render()
    hidden = true
    if (locks[0] !== undefined) locks[0].released = true
    await emit('visibilitychange')
    expect(request).toHaveBeenCalledTimes(1)
    hidden = false
    await emit('visibilitychange')
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('[AC 6.12] tries again on the next gesture after a refusal', async () => {
    request.mockImplementationOnce(() => Promise.reject(new DOMException('', 'NotAllowedError')))
    await render()
    expect(locks).toHaveLength(0)
    await emit('pointerup')
    expect(locks).toHaveLength(1)
  })

  it('releases a lock that arrives after the end', async () => {
    const { unmount } = renderHook(() => usePlaybackWakeLock(true))
    unmount()
    await act(() => Promise.resolve())
    expect(locks[0]?.released).toBe(true)
  })

  it('[AC 6.12] does nothing without the API', async () => {
    Reflect.deleteProperty(navigator, 'wakeLock')
    await expect(render()).resolves.toBeDefined()
  })
})
