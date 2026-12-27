import type { MutableRefObject } from 'react'
import { createElement } from 'react'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlaybackPlayerContainer } from '@/features/video/playback/PlaybackShell'
import { PlaybackControlsOverlay } from '@/features/video/playback/components/PlaybackControlsOverlay'
import { useLiveSeekWindow } from '@/features/video/playback/hooks/useLiveSeekWindow'
import { usePlaybackSeek } from '@/features/video/playback/hooks/usePlaybackSeek'
import { resolvePlaybackControlVisibility } from '@/features/video/playback/playbackControls'
import { resolveSubtitleRendererContract } from '@/features/video/playback/playbackSettings'
import {
  clampToLiveWindow,
  createLiveWindowStabilizer,
  resolveHlsJsLiveWindow,
  resolveSeekableLiveWindow,
  type HlsLiveWindowSource,
  type LiveSeekWindow,
} from '@/features/video/playback/playbackLiveWindow'

function ref<T>(value: T): MutableRefObject<T> {
  return { current: value }
}

function timeRanges(...ranges: [number, number][]): TimeRanges {
  return {
    length: ranges.length,
    start: (index: number) => ranges[index]![0],
    end: (index: number) => ranges[index]![1],
  }
}

function hlsSource(
  start: number,
  sync: number | null,
  live = true,
  startSN = 5,
): HlsLiveWindowSource {
  return {
    latestLevelDetails: { live, fragmentStart: start, startSN, targetduration: 3 },
    liveSyncPosition: sync,
  }
}

function makeVideo(seekable: TimeRanges, currentTime = 0): HTMLVideoElement {
  const video = document.createElement('video')
  Object.defineProperty(video, 'seekable', { configurable: true, writable: true, value: seekable })
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    writable: true,
    value: currentTime,
  })
  return video
}

describe('live HLS rewind window', () => {
  it('[AC 4.10a] resolves the hls.js window from the playlist start plus one target duration to liveSyncPosition', () => {
    expect(resolveHlsJsLiveWindow(hlsSource(100, 142))).toStrictEqual({
      start: 103,
      end: 142,
      isSliding: true,
    })
  })

  it('[AC 4.10a] starts at the very first fragment until old ones are deleted', () => {
    expect(resolveHlsJsLiveWindow(hlsSource(0, 6, true, 0))).toStrictEqual({
      start: 0,
      end: 6,
      isSliding: false,
    })
    expect(resolveSeekableLiveWindow(timeRanges([0, 6]))).toStrictEqual({
      start: 0,
      end: 6,
      isSliding: false,
    })
  })

  it('[AC 4.10a] ends where playback has proven to work when that is ahead of the player', () => {
    expect(resolveHlsJsLiveWindow(hlsSource(0, 0, true, 0), 7)?.end).toBe(7)
    expect(resolveHlsJsLiveWindow(hlsSource(0, 9, true, 0), 7)?.end).toBe(9)
    expect(resolveSeekableLiveWindow(timeRanges([0, 6]), 7)?.end).toBe(7)
  })

  it('[AC 4.10a] has no hls.js window without playlist details, a sync position, a live playlist, or a positive range', () => {
    expect(resolveHlsJsLiveWindow({ latestLevelDetails: null, liveSyncPosition: 142 })).toBeNull()
    expect(resolveHlsJsLiveWindow(hlsSource(100, null))).toBeNull()
    expect(resolveHlsJsLiveWindow(hlsSource(100, 142, false))).toBeNull()
    expect(resolveHlsJsLiveWindow(hlsSource(100, 103))).toBeNull()
  })

  it('[AC 4.10a] resolves the native HLS window from the last seekable range', () => {
    expect(resolveSeekableLiveWindow(timeRanges([0, 5], [10, 52]))).toStrictEqual({
      start: 13,
      end: 52,
      isSliding: true,
    })
    expect(resolveSeekableLiveWindow(timeRanges())).toBeNull()
    expect(resolveSeekableLiveWindow(timeRanges([0, Infinity]))).toBeNull()
    expect(resolveSeekableLiveWindow(timeRanges([0, 0]))).toBeNull()
    expect(resolveSeekableLiveWindow(timeRanges([10, 13]))).toBeNull()
  })

  it('[AC 4.10a] clamps a position into the window', () => {
    const window: LiveSeekWindow = { start: 10, end: 50 }
    expect(clampToLiveWindow(5, window)).toBe(10)
    expect(clampToLiveWindow(30, window)).toBe(30)
    expect(clampToLiveWindow(60, window)).toBe(50)
  })
})

describe('live window stabilizer', () => {
  it('[AC 4.10a] advances the end with real time instead of the stepwise playlist refreshes', () => {
    const stabilize = createLiveWindowStabilizer()
    expect(stabilize({ start: 100, end: 142, isSliding: true }, 0)).toStrictEqual({
      start: 105,
      end: 142,
    })
    // The playlist has not refreshed for 3 seconds, then jumps by one segment.
    expect(stabilize({ start: 100, end: 142, isSliding: true }, 3000)).toStrictEqual({
      start: 105,
      end: 145,
    })
    expect(stabilize({ start: 104, end: 146, isSliding: true }, 3500)).toStrictEqual({
      start: 105.5,
      end: 145.5,
    })
  })

  it('[AC 4.10a] keeps a constant length while a full playlist drops and gains 4 second segments', () => {
    const stabilize = createLiveWindowStabilizer()
    const lengths = new Set<number>()
    for (let second = 0; second < 120; second += 1) {
      const edge = 142 + Math.floor(second / 4) * 4
      const window = stabilize({ start: edge - 42, end: edge, isSliding: true }, second * 1000)
      if (second >= 8 && window !== null) {
        lengths.add(window.end - window.start)
      }
    }
    expect(lengths.size).toBe(1)
  })

  it('[AC 4.10a] snaps to the reported end once it differs by more than 4 seconds', () => {
    const stabilize = createLiveWindowStabilizer()
    stabilize({ start: 100, end: 142, isSliding: true }, 0)
    expect(stabilize({ start: 100, end: 142, isSliding: true }, 5000)).toStrictEqual({
      start: 105,
      end: 142,
    })
  })

  it('[AC 4.10a] grows continuously with the playlist and has no window under 5 seconds or without a source', () => {
    const stabilize = createLiveWindowStabilizer()
    const at = (end: number) => ({ start: 0, end, isSliding: false })
    expect(stabilize(at(1), 0)).toBeNull()
    expect(stabilize(at(4), 3000)).toBeNull()
    expect(stabilize(at(5), 4000)).toStrictEqual({ start: 0, end: 5 })
    expect(stabilize(at(5), 4250)).toStrictEqual({ start: 0, end: 5.25 })
    expect(stabilize(at(5), 4500)).toStrictEqual({ start: 0, end: 5.5 })
    expect(stabilize(null, 7000)).toBeNull()
  })
})

describe('useLiveSeekWindow', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('[AC 4.10a] prefers the hls.js window, follows it while paused, and stops once disabled', () => {
    const videoRef = ref<HTMLVideoElement | null>(makeVideo(timeRanges([0, 200])))
    const hlsPlayerRef = ref<HlsLiveWindowSource | null>(hlsSource(100, 142))
    const { result, rerender } = renderHook(
      ({ enabled }) => useLiveSeekWindow({ enabled, videoRef, hlsPlayerRef }),
      { initialProps: { enabled: true } },
    )
    act(() => vi.advanceTimersByTime(1000))
    expect(result.current).toStrictEqual({ start: 108, end: 142 })

    hlsPlayerRef.current = hlsSource(203, 245)
    act(() => vi.advanceTimersByTime(1000))
    expect(result.current).toStrictEqual({ start: 211, end: 245 })

    rerender({ enabled: false })
    expect(result.current).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('[AC 4.10a] falls back to video.seekable for native HLS and refreshes on timeupdate', () => {
    const video = makeVideo(timeRanges([0, 42]))
    const videoRef = ref<HTMLVideoElement | null>(video)
    const hlsPlayerRef = ref<HlsLiveWindowSource | null>(null)
    const { result } = renderHook(() =>
      useLiveSeekWindow({ enabled: true, videoRef, hlsPlayerRef }),
    )
    act(() => {
      video.dispatchEvent(new Event('timeupdate'))
    })
    expect(result.current).toStrictEqual({ start: 0, end: 42 })
  })

  it('[AC 4.10a] opens 5 seconds into playback and keeps its end after rewinding', () => {
    const video = makeVideo(timeRanges(), 0)
    const videoRef = ref<HTMLVideoElement | null>(video)
    // hls.js reports its sync position three segments behind the playlist, playback is ahead of it.
    const hlsPlayerRef = ref<HlsLiveWindowSource | null>(hlsSource(0, 0, true, 0))
    const { result } = renderHook(() =>
      useLiveSeekWindow({ enabled: true, videoRef, hlsPlayerRef }),
    )
    const playFor = (seconds: number) => {
      for (let second = 0; second < seconds; second += 1) {
        video.currentTime += 1
        act(() => vi.advanceTimersByTime(1000))
      }
    }
    playFor(4)
    expect(result.current).toBeNull()
    playFor(1)
    expect(result.current).toStrictEqual({ start: 0, end: 5 })

    playFor(15)
    hlsPlayerRef.current = hlsSource(0, 12, true, 0)
    video.currentTime = 10
    playFor(2)
    expect(result.current).toStrictEqual({ start: 0, end: 22 })
  })

  it('[AC 4.10a] takes the end from the player again after playback ran out of data', () => {
    const video = makeVideo(timeRanges(), 20)
    const videoRef = ref<HTMLVideoElement | null>(video)
    const hlsPlayerRef = ref<HlsLiveWindowSource | null>(hlsSource(0, 12, true, 0))
    const { result } = renderHook(() =>
      useLiveSeekWindow({ enabled: true, videoRef, hlsPlayerRef }),
    )
    act(() => vi.advanceTimersByTime(1000))
    expect(result.current?.end).toBe(20)
    video.currentTime = 14
    act(() => {
      video.dispatchEvent(new Event('waiting'))
      vi.advanceTimersByTime(1000)
    })
    expect(result.current?.end).toBe(14)
  })

  it('has no window while the video element is not mounted', () => {
    const { result } = renderHook(() =>
      useLiveSeekWindow({ enabled: true, videoRef: ref(null), hlsPlayerRef: ref(null) }),
    )
    act(() => vi.advanceTimersByTime(1000))
    expect(result.current).toBeNull()
  })
})

describe('live HLS seek bar before there is a window', () => {
  it('[AC 4.10a] is disabled with the thumb at the right end', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockReturnValue(undefined)
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue(undefined)
    const { container } = render(
      createElement(PlaybackPlayerContainer, {
        kind: 'live',
        sourceKind: 'hls-stream',
        streamingType: 'hls',
        mediaUrl: './streamfiles/stream1.m3u8',
      }),
    )
    const video = container.querySelector('video')!
    fireEvent.loadedData(video)
    fireEvent.canPlay(video)
    const seekBar = screen.getByLabelText<HTMLInputElement>('シーク')
    expect(seekBar).toBeDisabled()
    expect(seekBar.value).toBe(seekBar.max)
    expect(Number(seekBar.min)).toBeLessThan(Number(seekBar.max))
    vi.restoreAllMocks()
  })
})

describe('usePlaybackSeek with a live window', () => {
  function setup({
    currentTime,
    video,
    isPaused = false,
    liveWindow = { start: 103, end: 142 },
  }: {
    currentTime: number
    video: HTMLVideoElement | null
    isPaused?: boolean
    liveWindow?: LiveSeekWindow | null
  }) {
    return renderHook(() =>
      usePlaybackSeek({
        kind: 'live',
        videoRef: ref(video),
        isPausedRef: ref(isPaused),
        resumeAfterRestartRef: ref(null),
        currentTime,
        setCurrentTime: vi.fn(),
        duration: 0,
        effectiveDuration: 0,
        canSeek: true,
        liveWindow,
        activeBaseSeekSeconds: 0,
        activePlaybackStartUrl: undefined,
        restartPlaybackAt: vi.fn(),
      }),
    ).result.current
  }

  it('[AC 4.10a] moves within the window and never past its ends', () => {
    const video = makeVideo(timeRanges(), 130)
    setup({ currentTime: 130, video }).seekBy(-10)
    expect(video.currentTime).toBe(120)
    setup({ currentTime: 110, video }).seekBy(-30)
    expect(video.currentTime).toBe(103)
    setup({ currentTime: 130, video }).seekBy(30)
    expect(video.currentTime).toBe(142)
    const seek = setup({ currentTime: 130, video })
    act(() => seek.commitSeekBarTime(-20))
    expect(video.currentTime).toBe(122)
    act(() => seek.commitSeekBarTime(-90))
    expect(video.currentTime).toBe(103)
  })

  it('[AC 4.10a] does not seek a live stream again when a drag already ended', () => {
    const video = makeVideo(timeRanges(), 130)
    const seek = setup({ currentTime: 130, video })
    const seekBar = document.createElement('input')
    seekBar.type = 'range'
    seekBar.min = '-39'
    seekBar.max = '0'
    seekBar.value = '-30'
    seek.rangeSeekElementRef.current = seekBar
    act(() => seek.commitSeekBarTime())
    expect(video.currentTime).toBe(130)
  })

  it('[AC 4.10a] returns to the live edge and resumes playback when paused', () => {
    const video = makeVideo(timeRanges(), 110)
    const play = vi.fn(async () => undefined)
    video.play = play
    setup({ currentTime: 110, video }).seekToLiveEdge()
    expect(video.currentTime).toBe(142)
    expect(play).not.toHaveBeenCalled()

    setup({ currentTime: 110, video, isPaused: true }).seekToLiveEdge()
    expect(play).toHaveBeenCalledTimes(1)
  })

  it('does nothing when returning to the live edge without a window or a video element', () => {
    const video = makeVideo(timeRanges(), 110)
    setup({ currentTime: 110, video, liveWindow: null }).seekToLiveEdge()
    expect(video.currentTime).toBe(110)
    expect(() => setup({ currentTime: 110, video: null }).seekToLiveEdge()).not.toThrow()
  })
})

describe('live control visibility with a window', () => {
  const base = {
    duration: 0,
    isLive: true,
    viewportWidth: 1440,
    isMobilePlatform: true,
    canLockOrientation: false,
    isPictureInPictureEnabled: false,
    hasSubtitleTrack: false,
    liveWindow: { start: 103, end: 142 },
  }

  it('[AC 4.10a] enables seeking but not speed controls, and shows the position inside the window', () => {
    const controls = resolvePlaybackControlVisibility({ ...base, currentTime: 123 })
    expect(controls).toMatchObject({
      canSeek: true,
      showFastSeekControls: true,
      showSpeedControls: false,
      showLiveEdgeButton: true,
      timeDisplay: '00:20/00:39',
    })
  })

  it('[AC 4.10a] offers the return button only from 5 seconds behind the live edge', () => {
    const at = (currentTime: number) =>
      resolvePlaybackControlVisibility({ ...base, currentTime }).showLiveEdgeButton
    expect(at(137)).toBe(true)
    expect(at(137.1)).toBe(false)
    expect(at(150)).toBe(false)
  })

  it('[AC 4.10a] reports the end of the window as the position while following the live edge', () => {
    expect(resolvePlaybackControlVisibility({ ...base, currentTime: 139 }).timeDisplay).toBe(
      '00:39/00:39',
    )
  })

  it('[AC 4.10b] discards an unfinished drag when the controls are removed', () => {
    const onCancelSeekBarPreview = vi.fn()
    const noop = () => undefined
    const { unmount } = render(
      createElement(PlaybackControlsOverlay, {
        controlVisibility: resolvePlaybackControlVisibility({ ...base, currentTime: 120 }),
        subtitleContract: resolveSubtitleRendererContract({
          sourceKind: 'hls-stream',
          streamingType: 'hls',
          isForceEnableSubtitleStroke: true,
          isShowSubtitle: false,
          hasSubtitleTrack: false,
        }),
        isFullscreen: false,
        isPaused: false,
        playbackRate: 1,
        volume: 1,
        volumeLabel: 'VOL+',
        volumeIcon: 'volume-high',
        seekBarMin: -39,
        seekBarMax: 0,
        seekBarValue: -22,
        pendingSeekTime: -20,
        rangeSeekElementRef: ref(null),
        onRotateScreen: noop,
        onSeekBy: noop,
        onSeekToLiveEdge: noop,
        onTogglePlay: noop,
        onSetPlaybackRate: noop,
        onPreviewSeekBarTime: noop,
        onCommitSeekBarTime: noop,
        onCancelSeekBarPreview,
        onToggleMute: noop,
        onVolumeInput: noop,
        onToggleSubtitle: noop,
        onEnterPictureInPicture: noop,
        onToggleFullscreen: noop,
      }),
    )
    expect(onCancelSeekBarPreview).not.toHaveBeenCalled()
    unmount()
    expect(onCancelSeekBarPreview).toHaveBeenCalledTimes(1)
  })

  it('[AC 4.10a] ignores a window when the playback is not live', () => {
    expect(
      resolvePlaybackControlVisibility({ ...base, isLive: false, currentTime: 120 }),
    ).toMatchObject({ canSeek: false, showLiveEdgeButton: false, timeDisplay: '--:--/--:--' })
  })
})
