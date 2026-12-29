import { useEffect, useState, type RefObject } from 'react'

const RESOLUTION_EVENTS = ['loadedmetadata', 'resize', 'emptied'] as const

/**
 * The picture height of the playing video, as `<height>p` (requirements.md 9), or null while the
 * video has no picture size. hls.js and iOS HLS fire `resize` when a quality switch changes the
 * picture size, and `emptied` clears it when the stream is reopened.
 */
export function usePlaybackResolution(
  videoRef: RefObject<HTMLVideoElement | null>,
  hasMountedVideoElement: boolean | null,
): string | null {
  const [height, setHeight] = useState(0)

  useEffect(() => {
    const video = videoRef.current
    if (!hasMountedVideoElement || video === null) {
      return
    }
    const update = () => {
      setHeight(video.videoHeight)
    }
    for (const eventName of RESOLUTION_EVENTS) {
      video.addEventListener(eventName, update)
    }

    return () => {
      for (const eventName of RESOLUTION_EVENTS) {
        video.removeEventListener(eventName, update)
      }
    }
  }, [hasMountedVideoElement, videoRef])

  return height > 0 ? `${height}p` : null
}
