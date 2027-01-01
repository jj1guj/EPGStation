import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { useCallback, useRef, useState } from 'react'
import { rebuildDirectStreamUrlForSeek } from '../playbackLifecycle'
import type { PlaybackCompanion } from './usePlaybackCompanionAudio'
import { clampPlaybackSeek } from '../playbackControls'
import { clampToLiveWindow, type LiveSeekWindow } from '../playbackLiveWindow'
import { readSeekSeconds } from '../lib/playbackShellSupport'

export interface ResumeAfterRestart {
  playbackRate: number
  wasPaused: boolean
}

export interface PlaybackSeekInput {
  kind: string
  videoRef: MutableRefObject<HTMLVideoElement | null>
  /** Set while an audio element carries the sound; positions are read from and set through it. */
  companionRef?: MutableRefObject<PlaybackCompanion | null>
  isPausedRef: MutableRefObject<boolean>
  resumeAfterRestartRef: MutableRefObject<ResumeAfterRestart | null>
  currentTime: number
  setCurrentTime: Dispatch<SetStateAction<number>>
  duration: number
  effectiveDuration: number
  canSeek: boolean
  /** The rewind window of a live HLS stream; seeks are kept inside it. */
  liveWindow?: LiveSeekWindow | null
  activeBaseSeekSeconds: number
  activePlaybackStartUrl: string | undefined
  restartPlaybackAt: (nextUrl: string) => void
}

export function usePlaybackSeek({
  kind,
  videoRef,
  companionRef,
  isPausedRef,
  resumeAfterRestartRef,
  currentTime,
  setCurrentTime,
  duration,
  effectiveDuration,
  canSeek,
  liveWindow = null,
  activeBaseSeekSeconds,
  activePlaybackStartUrl,
  restartPlaybackAt,
}: PlaybackSeekInput) {
  // For a live HLS stream the seek bar counts back from the live edge (negative seconds), so a
  // dragged position does not move while the window slides.
  const seekBarOrigin = liveWindow?.end ?? 0
  const [pendingSeekTime, setPendingSeekTime] = useState<number | null>(null)
  const pendingSeekTimeRef = useRef<number | null>(null)
  const rangeSeekElementRef = useRef<HTMLInputElement | null>(null)

  const clearPendingSeek = useCallback(() => {
    pendingSeekTimeRef.current = null
    setPendingSeekTime(null)
  }, [])

  const seekMedia = useCallback(
    (video: HTMLVideoElement, time: number) => {
      const companion = companionRef?.current ?? null
      if (companion === null) {
        video.currentTime = time
      } else {
        companion.seek(time)
      }
    },
    [companionRef],
  )

  const seekToPlaybackTime = useCallback(
    (nextTime: number) => {
      const video = videoRef.current
      const nonNegativeTime = Number.isFinite(nextTime) && nextTime > 0 ? nextTime : 0
      const normalizedTime =
        liveWindow === null ? nonNegativeTime : clampToLiveWindow(nonNegativeTime, liveWindow)
      if (video === null) {
        setCurrentTime(normalizedTime)
        return
      }

      if (kind !== 'recorded-streaming') {
        seekMedia(video, normalizedTime)
        setCurrentTime(normalizedTime)
        return
      }

      const segmentDuration =
        Number.isFinite(video.duration) && video.duration > 0 ? video.duration : duration
      const relativeTime = normalizedTime - activeBaseSeekSeconds
      if (relativeTime >= 0 && relativeTime <= segmentDuration) {
        seekMedia(video, relativeTime)
        setCurrentTime(normalizedTime)
        return
      }

      if (activePlaybackStartUrl === undefined) {
        setCurrentTime(normalizedTime)
        return
      }

      resumeAfterRestartRef.current = {
        playbackRate: companionRef?.current?.playbackRate ?? video.playbackRate,
        wasPaused: isPausedRef.current,
      }

      restartPlaybackAt(
        rebuildDirectStreamUrlForSeek(
          activePlaybackStartUrl,
          Math.max(0, Math.floor(normalizedTime)),
        ),
      )
      setCurrentTime(normalizedTime)
    },
    [
      activeBaseSeekSeconds,
      activePlaybackStartUrl,
      companionRef,
      duration,
      isPausedRef,
      kind,
      liveWindow,
      restartPlaybackAt,
      resumeAfterRestartRef,
      seekMedia,
      setCurrentTime,
      videoRef,
    ],
  )

  /** Opens the stream again where it plays, after the server stopped it (requirements.md 3.19). */
  const restartAtCurrentPosition = useCallback(() => {
    const video = videoRef.current
    if (video === null || activePlaybackStartUrl === undefined) {
      return
    }
    const companion = companionRef?.current ?? null
    resumeAfterRestartRef.current = {
      playbackRate: companion?.playbackRate ?? video.playbackRate,
      wasPaused: isPausedRef.current,
    }
    if (kind !== 'recorded-streaming') {
      restartPlaybackAt(activePlaybackStartUrl)
      return
    }
    const mediaTime = companion?.currentTime ?? video.currentTime
    const relativeTime = Number.isFinite(mediaTime) && mediaTime > 0 ? mediaTime : 0
    restartPlaybackAt(
      rebuildDirectStreamUrlForSeek(
        activePlaybackStartUrl,
        Math.floor(activeBaseSeekSeconds + relativeTime),
      ),
    )
  }, [
    activeBaseSeekSeconds,
    activePlaybackStartUrl,
    companionRef,
    isPausedRef,
    kind,
    restartPlaybackAt,
    resumeAfterRestartRef,
    videoRef,
  ])

  const seekBy = useCallback(
    (deltaSeconds: number) => {
      const video = videoRef.current
      if (video === null || !canSeek) {
        return
      }
      const nextTime =
        liveWindow === null
          ? clampPlaybackSeek({ currentTime, deltaSeconds, duration: effectiveDuration })
          : clampToLiveWindow(currentTime + deltaSeconds, liveWindow)
      clearPendingSeek()
      seekToPlaybackTime(nextTime)
      setCurrentTime(nextTime)
    },
    [
      canSeek,
      clearPendingSeek,
      currentTime,
      effectiveDuration,
      liveWindow,
      seekToPlaybackTime,
      setCurrentTime,
      videoRef,
    ],
  )

  const seekToLiveEdge = useCallback(() => {
    const video = videoRef.current
    if (video === null || liveWindow === null) {
      return
    }
    clearPendingSeek()
    seekToPlaybackTime(liveWindow.end)
    if (isPausedRef.current) {
      void (companionRef?.current ?? video).play().catch((error: unknown) => {
        console.warn('video.play() failed', error)
      })
    }
  }, [clearPendingSeek, companionRef, isPausedRef, liveWindow, seekToPlaybackTime, videoRef])

  const commitSeekBarTime = useCallback(
    (nextTime: number | null = pendingSeekTimeRef.current) => {
      // One drag reports its end through several events (pointerup, touchend, blur). Only the first
      // one finds a pending value; a second seek would throw away what the first has loaded.
      if (nextTime === null) {
        return
      }
      seekToPlaybackTime(seekBarOrigin + nextTime)
      clearPendingSeek()
    },
    [clearPendingSeek, seekBarOrigin, seekToPlaybackTime],
  )

  const previewSeekBarTime = useCallback(
    (nextTime: number) => {
      if (Number.isFinite(nextTime)) {
        pendingSeekTimeRef.current = nextTime
        setPendingSeekTime(nextTime)
        setCurrentTime(seekBarOrigin + nextTime)
        return
      }
      clearPendingSeek()
      setCurrentTime(0)
    },
    [clearPendingSeek, seekBarOrigin, setCurrentTime],
  )

  const handleSeeking = () => {
    const video = videoRef.current
    if (video === null || !Number.isFinite(video.duration) || video.duration <= 0) {
      return
    }

    const currentStartUrl = activePlaybackStartUrl
    if (currentStartUrl === undefined) {
      return
    }

    const baseSeekSeconds = readSeekSeconds(currentStartUrl)
    if (video.currentTime >= 0 && video.currentTime <= video.duration) {
      return
    }

    const nextSeekSeconds = Math.max(0, Math.floor(baseSeekSeconds + video.currentTime))
    resumeAfterRestartRef.current = {
      playbackRate: companionRef?.current?.playbackRate ?? video.playbackRate,
      wasPaused: isPausedRef.current,
    }

    restartPlaybackAt(rebuildDirectStreamUrlForSeek(currentStartUrl, nextSeekSeconds))
  }

  const handleTimeUpdate = () => {
    const video = videoRef.current
    if (video === null) {
      return
    }
    if (pendingSeekTime !== null) {
      return
    }
    const mediaTime = companionRef?.current?.currentTime ?? video.currentTime
    const relativeTime = Number.isFinite(mediaTime) && mediaTime > 0 ? mediaTime : 0
    setCurrentTime(
      kind === 'recorded-streaming' ? activeBaseSeekSeconds + relativeTime : relativeTime,
    )
  }

  return {
    pendingSeekTime,
    rangeSeekElementRef,
    seekBy,
    restartAtCurrentPosition,
    seekToLiveEdge,
    commitSeekBarTime,
    previewSeekBarTime,
    clearPendingSeek,
    handleSeeking,
    handleTimeUpdate,
  }
}
