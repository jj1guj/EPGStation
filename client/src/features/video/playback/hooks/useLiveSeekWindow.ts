import type { MutableRefObject } from 'react'
import { useEffect, useState } from 'react'
import {
  createLiveWindowStabilizer,
  resolveHlsJsLiveWindow,
  resolveSeekableLiveWindow,
  type HlsLiveWindowSource,
  type LiveSeekWindow,
} from '../playbackLiveWindow'

const REFRESH_INTERVAL_MS = 1000

export interface LiveSeekWindowInput {
  /** True while a live HLS stream is attached to the video element. */
  enabled: boolean
  videoRef: MutableRefObject<HTMLVideoElement | null>
  /** Null when the browser plays HLS natively. */
  hlsPlayerRef: MutableRefObject<HlsLiveWindowSource | null>
}

/**
 * The rewind window of a live HLS stream, or null while there is none. The window slides forward
 * even while playback is paused (no `timeupdate`), so it is also refreshed on an interval.
 */
export function useLiveSeekWindow({
  enabled,
  videoRef,
  hlsPlayerRef,
}: LiveSeekWindowInput): LiveSeekWindow | null {
  const [liveWindow, setLiveWindow] = useState<LiveSeekWindow | null>(null)

  useEffect(() => {
    const video = videoRef.current
    if (!enabled || video === null) {
      return
    }

    const stabilize = createLiveWindowStabilizer()
    // The newest position playback has reached, as its lead over the clock: constant while playing.
    let playedLead = -Infinity
    const refresh = () => {
      const hls = hlsPlayerRef.current
      const nowMs = performance.now()
      const now = nowMs / 1000
      if (!video.seeking) {
        playedLead = Math.max(playedLead, video.currentTime - now)
      }
      const playedEnd = now + playedLead
      setLiveWindow(
        stabilize(
          hls === null
            ? resolveSeekableLiveWindow(video.seekable, playedEnd)
            : resolveHlsJsLiveWindow(hls, playedEnd),
          nowMs,
        ),
      )
    }
    const forgetPlayedEnd = () => {
      // Playback ran out of data there, so it was too close to the end of the playlist.
      if (!video.seeking) {
        playedLead = -Infinity
      }
    }
    const timerId = setInterval(refresh, REFRESH_INTERVAL_MS)
    video.addEventListener('timeupdate', refresh)
    video.addEventListener('waiting', forgetPlayedEnd)

    return () => {
      clearInterval(timerId)
      video.removeEventListener('timeupdate', refresh)
      video.removeEventListener('waiting', forgetPlayedEnd)
      setLiveWindow(null)
    }
  }, [enabled, hlsPlayerRef, videoRef])

  return liveWindow
}
