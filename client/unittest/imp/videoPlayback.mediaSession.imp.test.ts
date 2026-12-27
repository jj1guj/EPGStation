import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  usePlaybackMediaSession,
  type PlaybackMediaSessionInput,
} from '@/features/video/playback/hooks/usePlaybackMediaSession'

type Handler = ((details: MediaSessionActionDetails) => void) | null

const handlers = new Map<string, Handler>()
const session = {
  metadata: null as unknown,
  playbackState: 'none',
  setActionHandler: vi.fn((action: string, handler: Handler) => {
    handlers.set(action, handler)
  }),
  setPositionState: vi.fn(),
}

function input(overrides: Partial<PlaybackMediaSessionInput> = {}): PlaybackMediaSessionInput {
  return {
    enabled: true,
    title: '番組',
    artist: '局',
    isPaused: false,
    isLive: false,
    canSeek: true,
    currentTime: 12.3,
    duration: 100,
    playbackRate: 1.5,
    onPlay: vi.fn(),
    onPause: vi.fn(),
    onSeekBy: vi.fn(),
    onSeekTo: vi.fn(),
    ...overrides,
  }
}

function call(action: string, details: object = {}) {
  handlers.get(action)?.({ action, ...details } as MediaSessionActionDetails)
}

describe('usePlaybackMediaSession', () => {
  beforeEach(() => {
    handlers.clear()
    vi.clearAllMocks()
    session.metadata = null
    session.playbackState = 'none'
    Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: session })
    vi.stubGlobal(
      'MediaMetadata',
      class {
        constructor(init: object) {
          Object.assign(this, init)
        }
      },
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(navigator, 'mediaSession')
  })

  it('[AC 6.8] publishes the program, the state and the position', () => {
    const { rerender } = renderHook((props) => usePlaybackMediaSession(props), {
      initialProps: input(),
    })
    expect(session.metadata).toMatchObject({ title: '番組', artist: '局' })
    expect(session.playbackState).toBe('playing')
    expect(session.setPositionState).toHaveBeenLastCalledWith({
      duration: 100,
      playbackRate: 1.5,
      position: 12,
    })

    rerender(input({ isPaused: true }))
    expect(session.playbackState).toBe('paused')
  })

  it('[AC 6.8] routes the lock screen controls to the latest callbacks', () => {
    const { rerender } = renderHook((props) => usePlaybackMediaSession(props), {
      initialProps: input(),
    })
    const latest = input()
    rerender(latest)
    call('play')
    call('pause')
    call('seekbackward')
    call('seekforward', { seekOffset: 15 })
    call('seekto', { seekTime: 33 })
    expect(latest.onPlay).toHaveBeenCalledTimes(1)
    expect(latest.onPause).toHaveBeenCalledTimes(1)
    expect(latest.onSeekBy).toHaveBeenNthCalledWith(1, -10)
    expect(latest.onSeekBy).toHaveBeenNthCalledWith(2, 15)
    expect(latest.onSeekTo).toHaveBeenCalledWith(33)
  })

  it('[AC 6.8] offers no position for live, and no seek without a seekable range', () => {
    const { rerender } = renderHook((props) => usePlaybackMediaSession(props), {
      initialProps: input({ isLive: true }),
    })
    expect(handlers.get('seekbackward')).toBeTypeOf('function')
    expect(handlers.get('seekto')).toBeNull()
    expect(session.setPositionState).toHaveBeenLastCalledWith()

    rerender(input({ isLive: true, canSeek: false }))
    expect(handlers.get('seekbackward')).toBeNull()
    expect(handlers.get('seekforward')).toBeNull()
  })

  it('ignores an action the browser does not know', () => {
    session.setActionHandler.mockImplementationOnce(() => {
      throw new TypeError('unsupported')
    })
    expect(() => renderHook(() => usePlaybackMediaSession(input()))).not.toThrow()
  })

  it('[AC 6.8] clears everything when playback ends', () => {
    const { unmount } = renderHook(() => usePlaybackMediaSession(input()))
    unmount()
    expect(session.metadata).toBeNull()
    expect(session.playbackState).toBe('none')
    expect([...handlers.values()].every((handler) => handler === null)).toBe(true)
  })

  it('does nothing while disabled, or without the API', () => {
    renderHook(() => usePlaybackMediaSession(input({ enabled: false })))
    expect(session.setActionHandler).not.toHaveBeenCalled()
    Reflect.deleteProperty(navigator, 'mediaSession')
    expect(() => renderHook(() => usePlaybackMediaSession(input()))).not.toThrow()
  })
})
