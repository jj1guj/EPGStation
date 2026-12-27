import { useEffect, useRef } from 'react'

const DEFAULT_SEEK_OFFSET_SECONDS = 10

export interface PlaybackMediaSessionInput {
  enabled: boolean
  title: string | undefined
  artist: string | undefined
  isPaused: boolean
  isLive: boolean
  canSeek: boolean
  currentTime: number
  duration: number
  playbackRate: number
  onPlay: () => void
  onPause: () => void
  onSeekBy: (deltaSeconds: number) => void
  onSeekTo: (time: number) => void
}

function setActionHandler(action: MediaSessionAction, handler: MediaSessionActionHandler | null) {
  try {
    navigator.mediaSession.setActionHandler(action, handler)
  } catch {
    // Browsers throw for an action they do not know; the other controls still work.
  }
}

/** The lock screen's program name and controls (requirements.md 6.8). */
export function usePlaybackMediaSession(input: PlaybackMediaSessionInput): void {
  const { title, artist, isPaused, isLive, canSeek, currentTime, duration, playbackRate } = input
  const enabled = input.enabled && 'mediaSession' in navigator
  const hasPosition = !isLive && duration > 0
  const position = Math.min(duration, Math.floor(currentTime))
  const latestRef = useRef(input)

  useEffect(() => {
    latestRef.current = input
  })

  useEffect(() => {
    if (!enabled) {
      return
    }
    const { mediaSession } = navigator
    setActionHandler('play', () => {
      latestRef.current.onPlay()
    })
    setActionHandler('pause', () => {
      latestRef.current.onPause()
    })

    return () => {
      setActionHandler('play', null)
      setActionHandler('pause', null)
      mediaSession.metadata = null
      mediaSession.playbackState = 'none'
      mediaSession.setPositionState()
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) {
      return
    }
    const seekBy = (direction: number) => (details: MediaSessionActionDetails) => {
      latestRef.current.onSeekBy(direction * (details.seekOffset ?? DEFAULT_SEEK_OFFSET_SECONDS))
    }
    setActionHandler('seekbackward', canSeek ? seekBy(-1) : null)
    setActionHandler('seekforward', canSeek ? seekBy(1) : null)
    setActionHandler(
      'seekto',
      canSeek && hasPosition
        ? ({ seekTime }) => {
            if (seekTime !== undefined) {
              latestRef.current.onSeekTo(seekTime)
            }
          }
        : null,
    )

    return () => {
      setActionHandler('seekbackward', null)
      setActionHandler('seekforward', null)
      setActionHandler('seekto', null)
    }
  }, [canSeek, enabled, hasPosition])

  useEffect(() => {
    if (enabled && 'MediaMetadata' in window) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: title ?? 'EPGStation',
        artist: artist ?? '',
        artwork: [{ src: './icon/icon-512.png', sizes: '512x512', type: 'image/png' }],
      })
    }
  }, [artist, enabled, title])

  useEffect(() => {
    if (enabled) {
      navigator.mediaSession.playbackState = isPaused ? 'paused' : 'playing'
    }
  }, [enabled, isPaused])

  useEffect(() => {
    if (!enabled) {
      return
    }
    if (hasPosition) {
      navigator.mediaSession.setPositionState({ duration, playbackRate, position })
    } else {
      navigator.mediaSession.setPositionState()
    }
  }, [duration, enabled, hasPosition, playbackRate, position])
}
