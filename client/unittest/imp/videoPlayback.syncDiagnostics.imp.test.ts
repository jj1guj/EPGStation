import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  formatSyncDiagnostics,
  usePlaybackSyncDiagnostics,
  type SyncDiagnosticsSource,
} from '@/features/video/playback/hooks/usePlaybackSyncDiagnostics'

describe('formatSyncDiagnostics', () => {
  it.each([
    [{ drift: 0.354, state: null, videoReadyState: 4, audioReadyState: 4 }, '+0.35s v4/a4'],
    [{ drift: -1.2, state: '無音', videoReadyState: 1, audioReadyState: 4 }, '-1.20s 無音 v1/a4'],
    [{ drift: Number.NaN, state: null, videoReadyState: 0, audioReadyState: 0 }, '?s v0/a0'],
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

  it('[AC 9.4] reads the diagnostics every 250ms while the audio carries the sound', () => {
    let drift = 0.1
    const companion: SyncDiagnosticsSource = {
      diagnostics: () => ({ drift, state: null, videoReadyState: 4, audioReadyState: 4 }),
    }
    const { result } = renderHook(() => usePlaybackSyncDiagnostics({ current: companion }, true))
    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(result.current).toBe('+0.10s v4/a4')

    drift = -0.5
    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(result.current).toBe('-0.50s v4/a4')
  })

  it('[AC 9.4] shows nothing while the video carries the sound', () => {
    const { result } = renderHook(() => usePlaybackSyncDiagnostics({ current: null }, false))
    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(result.current).toBeNull()
  })
})
