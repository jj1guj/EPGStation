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
    const refresh = () => {
      const hls = hlsPlayerRef.current
      setLiveWindow(
        stabilize(
          hls === null ? resolveSeekableLiveWindow(video.seekable) : resolveHlsJsLiveWindow(hls),
          performance.now(),
        ),
      )
    }
    const timerId = setInterval(refresh, REFRESH_INTERVAL_MS)
    video.addEventListener('timeupdate', refresh)

    return () => {
      clearInterval(timerId)
      video.removeEventListener('timeupdate', refresh)
      setLiveWindow(null)
    }
  }, [enabled, hlsPlayerRef, videoRef])

  return liveWindow
}
