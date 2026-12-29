import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { readQualitySwitchSeconds } from '../playbackQuality'
import { readResumeSeconds, savePlaybackPosition } from '../recordedPlaybackPositions'

/** The recording being played, and where playback starts. */
export interface RecordedPlaybackTarget {
  videoFileId: number
  recordedId: number | null
  path: string
  resumeSeconds: number | null
  /** Whether the start is offered with `最初から再生`; not for a switch of quality. */
  showsResumeNotice: boolean
}

const SAVE_STEP_SECONDS = 5
const STARTED_SECONDS = 1
const NOTICE_MS = 8000
/** How far from a Media Fragment's start the media may be and still count as started there. */
const FRAGMENT_TOLERANCE_SECONDS = 1

/**
 * Reads the saved position once, when the recording is opened, or takes the position a switch of
 * quality left off at from the router state (requirements.md 8 の 4).
 */
export function useRecordedPlaybackTarget(
  route: { videoFileId: number; recordedId: number | null } | null,
  pathname: string,
  search: string,
  routerState?: unknown,
): RecordedPlaybackTarget | undefined {
  const parameters = new URLSearchParams(search)
  parameters.delete('timestamp')
  const path = `${pathname}?${parameters.toString()}`
  const videoFileId = route?.videoFileId
  const recordedId = route?.recordedId ?? null
  const switchSeconds = readQualitySwitchSeconds(routerState)

  return useMemo(() => {
    if (videoFileId === undefined) {
      return undefined
    }

    return switchSeconds === null
      ? {
          videoFileId,
          recordedId,
          path,
          resumeSeconds: readResumeSeconds(videoFileId),
          showsResumeNotice: true,
        }
      : { videoFileId, recordedId, path, resumeSeconds: switchSeconds, showsResumeNotice: false }
  }, [path, recordedId, switchSeconds, videoFileId])
}

export interface RecordedPlaybackPositionInput {
  target: RecordedPlaybackTarget | undefined
  /** The stream itself starts at the position (`ss`). */
  startsAtPosition: boolean
  /**
   * The media URL carries the position as a Media Fragment; this reads where the media has started,
   * to seek in a browser that does not follow it.
   */
  readFragmentStart?: () => number
  isInProgressRecording: boolean
  currentTime: number
  duration: number
  isPaused: boolean
  isSeekBarDragged: boolean
  setCurrentTime: (time: number) => void
  seekTo: (time: number) => void
}

/** Resumes a recording and keeps its saved position up to date (requirements.md 7). */
export function useRecordedPlaybackPosition(input: RecordedPlaybackPositionInput) {
  const { target, startsAtPosition, currentTime, isPaused, isSeekBarDragged } = input
  const { setCurrentTime, seekTo } = input
  const [readyTarget, setReadyTarget] = useState<RecordedPlaybackTarget | null>(null)
  const [noticeTarget, setNoticeTarget] = useState<RecordedPlaybackTarget | null>(null)
  const isReady = target !== undefined && readyTarget === target
  const latestRef = useRef(input)
  /** Where playback began, until it has moved from there. */
  const startRef = useRef<number | null>(null)
  const hasStartedRef = useRef(false)
  const savedPositionRef = useRef(0)

  const save = useCallback(() => {
    const latest = latestRef.current
    if (latest.target === undefined || !hasStartedRef.current || latest.isSeekBarDragged) {
      return
    }
    savedPositionRef.current = latest.currentTime
    savePlaybackPosition({
      videoFileId: latest.target.videoFileId,
      recordedId: latest.target.recordedId,
      path: latest.target.path,
      position: latest.currentTime,
      duration: latest.duration,
      isInProgressRecording: latest.isInProgressRecording,
    })
  }, [])

  useEffect(() => {
    latestRef.current = input
  })

  useEffect(() => {
    const saveWhenHidden = () => {
      if (document.hidden) {
        save()
      }
    }
    document.addEventListener('visibilitychange', saveWhenHidden)
    window.addEventListener('pagehide', save)

    return () => {
      document.removeEventListener('visibilitychange', saveWhenHidden)
      window.removeEventListener('pagehide', save)
      save()
      startRef.current = null
      hasStartedRef.current = false
    }
  }, [save, target])

  useEffect(() => {
    if (!isReady || isSeekBarDragged) {
      return
    }
    startRef.current ??= currentTime
    if (!hasStartedRef.current) {
      if (Math.abs(currentTime - startRef.current) <= STARTED_SECONDS) {
        return
      }
      hasStartedRef.current = true
      save()
    } else if (Math.abs(currentTime - savedPositionRef.current) >= SAVE_STEP_SECONDS) {
      save()
    }
  }, [currentTime, isReady, isSeekBarDragged, save])

  useEffect(() => {
    if (isPaused) {
      save()
    }
  }, [isPaused, save])

  const handleLoadedMetadata = () => {
    if (target === undefined || isReady) {
      return
    }
    setReadyTarget(target)
    if (target.resumeSeconds === null) {
      return
    }
    if (target.showsResumeNotice) {
      setNoticeTarget(target)
    }
    const { readFragmentStart } = input
    if (
      startsAtPosition ||
      (readFragmentStart !== undefined &&
        Math.abs(readFragmentStart() - target.resumeSeconds) <= FRAGMENT_TOLERANCE_SECONDS)
    ) {
      setCurrentTime(target.resumeSeconds)
    } else {
      seekTo(target.resumeSeconds)
    }
  }

  const isNoticeShown = target !== undefined && noticeTarget === target
  useEffect(() => {
    if (!isNoticeShown || isPaused) {
      return
    }
    const timerId = setTimeout(() => {
      setNoticeTarget(null)
    }, NOTICE_MS)

    return () => {
      clearTimeout(timerId)
    }
  }, [isNoticeShown, isPaused])

  return {
    handleLoadedMetadata,
    resumedSeconds: isNoticeShown ? target.resumeSeconds : null,
    startOver: () => {
      setNoticeTarget(null)
      seekTo(0)
    },
  }
}
