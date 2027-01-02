import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  formatSyncDiagnostics,
  usePlaybackSyncDiagnostics,
  type SyncDiagnosticsSource,
} from '@/features/video/playback/hooks/usePlaybackSyncDiagnostics'

describe('formatSyncDiagnostics', () => {
  it.each([
    [
      {
        drift: 0.354,
        state: null,
        videoReadyState: 4,
        audioReadyState: 4,
        pictureLag: 0.18,
        offset: null,
      },
      '+0.35s v4/a4 表示遅れ0.18s',
    ],
    [
      {
        drift: -1.2,
        state: '無音',
        videoReadyState: 1,
        audioReadyState: 4,
        pictureLag: 0,
        offset: 12.3,
      },
      '-1.20s 無音 v1/a4 表示遅れ0.00s 時刻差12.30s',
    ],
    [
      {
        drift: Number.NaN,
        state: null,
        videoReadyState: 0,
        audioReadyState: 0,
        pictureLag: 0,
        offset: null,
      },
      '?s v0/a0 表示遅れ0.00s',
    ],
  ] as const)('[AC 9.4] shows %o as %s', (diagnostics, text) => {
    expect(formatSyncDiagnostics(diagnostics)).toBe(text)
  })
})

describe('usePlaybackSyncDiagnostics', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('[AC 9.4] reads the diagnostics only when it sends them, and shows nothing', () => {
    const fetcher = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetcher)
    const diagnostics = vi.fn(() => ({
      drift: 0.1,
      state: null,
      videoReadyState: 4,
      audioReadyState: 4,
      pictureLag: 0,
      offset: null,
    }))
    const { result } = renderHook(() =>
      usePlaybackSyncDiagnostics({ current: { diagnostics } }, true, './api/streams'),
    )
    act(() => {
      vi.advanceTimersByTime(4750)
    })
    expect(diagnostics).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(diagnostics).toHaveBeenCalledTimes(1)
    expect(result.current).toBeUndefined()
    vi.unstubAllGlobals()
  })

  it('[AC 9.4] sends the diagnostics to the server every 5 seconds', () => {
    const fetcher = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetcher)
    const companion: SyncDiagnosticsSource = {
      diagnostics: () => ({
        drift: 0.1,
        state: null,
        videoReadyState: 4,
        audioReadyState: 4,
        pictureLag: 0,
        offset: null,
      }),
    }
    const companionRef = { current: companion }
    renderHook(() =>
      usePlaybackSyncDiagnostics(companionRef, true, './api/streams?isHalfWidth=true'),
    )
    act(() => {
      vi.advanceTimersByTime(4750)
    })
    expect(fetcher).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(250)
    })

    expect(fetcher).toHaveBeenCalledWith(
      `./api/streams?isHalfWidth=true&syncdiag=${encodeURIComponent('+0.10s v4/a4 表示遅れ0.00s')}`,
    )
    vi.unstubAllGlobals()
  })

  it('[AC 9.4] adds the timeline details to what is sent', () => {
    const fetcher = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetcher)
    const companion: SyncDiagnosticsSource = {
      diagnostics: () => ({
        drift: 0.01,
        state: null,
        videoReadyState: 4,
        audioReadyState: 4,
        pictureLag: 0,
        offset: 0.19,
        detail: 'v起点00:31:00.186 a起点00:31:00.000',
      }),
    }
    renderHook(() =>
      usePlaybackSyncDiagnostics({ current: companion }, true, './api/streams?isHalfWidth=true'),
    )
    act(() => {
      vi.advanceTimersByTime(5000)
    })

    expect(fetcher).toHaveBeenCalledWith(
      `./api/streams?isHalfWidth=true&syncdiag=${encodeURIComponent('+0.01s v4/a4 表示遅れ0.00s 時刻差0.19s v起点00:31:00.186 a起点00:31:00.000')}`,
    )
    vi.unstubAllGlobals()
  })

  it('[AC 9.4] sends nothing while the video carries the sound', () => {
    const fetcher = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetcher)
    const companion: SyncDiagnosticsSource = {
      diagnostics: () => ({
        drift: 0.1,
        state: null,
        videoReadyState: 4,
        audioReadyState: 4,
        pictureLag: 0,
        offset: null,
      }),
    }
    renderHook(() => usePlaybackSyncDiagnostics({ current: companion }, false, './api/streams'))
    act(() => {
      vi.advanceTimersByTime(10_000)
    })

    expect(fetcher).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
