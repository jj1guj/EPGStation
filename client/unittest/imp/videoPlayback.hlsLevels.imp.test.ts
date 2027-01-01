import { act, renderHook } from '@testing-library/react'
import Hls from 'hls.js'
import { describe, expect, it, vi } from 'vitest'
import { usePlaybackHlsLevels } from '@/features/video/playback/hooks/usePlaybackHlsLevels'
import {
  resolveHlsLevelChoice,
  type HlsLevelSource,
} from '@/features/video/playback/playbackHlsLevels'

/** hls.js orders levels by bitrate; the audio-only variant has no picture. */
const LEVELS = [{ height: 0 }, { height: 360 }, { height: 480 }, { height: 720 }, { height: 1080 }]

class FakeHls implements HlsLevelSource {
  levels: { height: number }[] = []
  manualLevel = -1
  nextLevelSet: number[] = []
  currentLevelSet: number[] = []
  private readonly handlers = new Map<string, Set<(event: string, data: unknown) => void>>()

  set nextLevel(level: number) {
    this.nextLevelSet.push(level)
    this.manualLevel = level
  }

  set currentLevel(level: number) {
    this.currentLevelSet.push(level)
    this.manualLevel = level
  }

  on(event: string, handler: (event: string, data: unknown) => void) {
    const set = this.handlers.get(event) ?? new Set()
    set.add(handler)
    this.handlers.set(event, set)
  }

  off(event: string, handler: (event: string, data: unknown) => void) {
    this.handlers.get(event)?.delete(handler)
  }

  emit(event: string, data?: unknown) {
    this.handlers.get(event)?.forEach((handler) => {
      handler(event, data)
    })
  }

  listenerCount() {
    return [...this.handlers.values()].reduce((count, set) => count + set.size, 0)
  }
}

describe('quality list of a multi-quality HLS stream', () => {
  it('[AC 8.6] lists 自動 and the picture heights, highest first, without the audio-only variant', () => {
    expect(resolveHlsLevelChoice(LEVELS, -1)).toEqual({
      names: ['自動', '1080p', '720p', '480p', '360p'],
      current: 0,
      levelIndexes: [-1, 4, 3, 2, 1],
    })
  })

  it('[AC 8.6] marks the fixed quality as the current one', () => {
    expect(resolveHlsLevelChoice(LEVELS, 3)?.current).toBe(2)
  })

  it('[AC 8.6] offers no list for a stream with a single picture size', () => {
    expect(resolveHlsLevelChoice([{ height: 0 }, { height: 1080 }], -1)).toBeNull()
  })
})

function renderLevels(
  hls: FakeHls | null,
  listener?: {
    onSwitch: () => void
    onSwitchPlaying: () => void
    onAutoSwitchPlaying?: () => void
  },
) {
  return renderHook(
    ({ url }: { url: string | undefined }) =>
      usePlaybackHlsLevels({ current: hls as unknown as Hls | null }, url, listener),
    { initialProps: { url: './streamfiles/stream1.m3u8' as string | undefined } },
  )
}

describe('usePlaybackHlsLevels', () => {
  it('[AC 8.6] offers the levels once hls.js has read the master playlist', () => {
    const hls = new FakeHls()
    const { result } = renderLevels(hls)
    expect(result.current).toBeNull()

    hls.levels = LEVELS
    act(() => {
      hls.emit(Hls.Events.MANIFEST_PARSED)
    })

    expect(result.current?.names).toEqual(['自動', '1080p', '720p', '480p', '360p'])
    expect(result.current?.current).toBe(0)
  })

  it('[AC 8.6] fixes the chosen quality in hls.js at once, without reopening the stream', () => {
    const hls = new FakeHls()
    hls.levels = LEVELS
    const { result } = renderLevels(hls)

    act(() => {
      result.current?.onSelect(2)
    })

    expect(hls.currentLevelSet).toEqual([3])
    expect(hls.nextLevelSet).toEqual([])
    expect(result.current?.current).toBe(2)
  })

  it('[AC 8.6] goes back to choosing by the connection speed when 自動 is chosen', () => {
    const hls = new FakeHls()
    hls.levels = LEVELS
    hls.manualLevel = 4
    const { result } = renderLevels(hls)
    expect(result.current?.current).toBe(1)

    act(() => {
      result.current?.onSelect(0)
    })

    expect(hls.nextLevelSet).toEqual([-1])
    expect(hls.currentLevelSet).toEqual([])
    expect(result.current?.current).toBe(0)
  })

  it('[AC 8.6] reports a fixed quality when it is chosen and when its first fragment plays', () => {
    const hls = new FakeHls()
    hls.levels = LEVELS
    const listener = { onSwitch: vi.fn(), onSwitchPlaying: vi.fn() }
    const { result } = renderLevels(hls, listener)

    act(() => {
      result.current?.onSelect(2)
    })
    expect(listener.onSwitch).toHaveBeenCalledTimes(1)
    expect(listener.onSwitchPlaying).not.toHaveBeenCalled()

    hls.emit(Hls.Events.FRAG_CHANGED, { frag: { level: 0 } })
    expect(listener.onSwitchPlaying).not.toHaveBeenCalled()
    hls.emit(Hls.Events.FRAG_CHANGED, { frag: { level: 3 } })
    hls.emit(Hls.Events.FRAG_CHANGED, { frag: { level: 3 } })
    expect(listener.onSwitchPlaying).toHaveBeenCalledTimes(1)
  })

  it('[AC 8.6] reports nothing for 自動, which keeps what is loaded', () => {
    const hls = new FakeHls()
    hls.levels = LEVELS
    hls.manualLevel = 3
    const listener = { onSwitch: vi.fn(), onSwitchPlaying: vi.fn() }
    const { result } = renderLevels(hls, listener)

    act(() => {
      result.current?.onSelect(0)
    })

    expect(listener.onSwitch).not.toHaveBeenCalled()
  })

  it('[AC 8.6] reports a fragment of another quality that 自動 chose, once it plays', () => {
    const hls = new FakeHls()
    hls.levels = LEVELS
    const listener = { onSwitch: vi.fn(), onSwitchPlaying: vi.fn(), onAutoSwitchPlaying: vi.fn() }
    renderLevels(hls, listener)

    hls.emit(Hls.Events.FRAG_CHANGED, { frag: { level: 4 } })
    hls.emit(Hls.Events.FRAG_CHANGED, { frag: { level: 4 } })
    expect(listener.onAutoSwitchPlaying).not.toHaveBeenCalled()
    hls.emit(Hls.Events.FRAG_CHANGED, { frag: { level: 3 } })
    hls.emit(Hls.Events.FRAG_CHANGED, { frag: { level: 3 } })

    expect(listener.onAutoSwitchPlaying).toHaveBeenCalledTimes(1)
  })

  it('[AC 8.6] leaves the switch to a fixed quality to its own report', () => {
    const hls = new FakeHls()
    hls.levels = LEVELS
    const listener = { onSwitch: vi.fn(), onSwitchPlaying: vi.fn(), onAutoSwitchPlaying: vi.fn() }
    const { result } = renderLevels(hls, listener)
    hls.emit(Hls.Events.FRAG_CHANGED, { frag: { level: 4 } })

    act(() => {
      result.current?.onSelect(2)
    })
    hls.emit(Hls.Events.FRAG_CHANGED, { frag: { level: 3 } })

    expect(listener.onSwitchPlaying).toHaveBeenCalledTimes(1)
    expect(listener.onAutoSwitchPlaying).not.toHaveBeenCalled()
  })

  it('stops listening to hls.js when the stream goes away', () => {
    const hls = new FakeHls()
    const { rerender } = renderLevels(hls)
    expect(hls.listenerCount()).toBeGreaterThan(0)

    rerender({ url: undefined })

    expect(hls.listenerCount()).toBe(0)
  })

  it('offers no list without hls.js', () => {
    const { result } = renderLevels(null)

    expect(result.current).toBeNull()
  })
})
