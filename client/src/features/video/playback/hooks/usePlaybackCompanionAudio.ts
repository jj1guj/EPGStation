import type { MutableRefObject } from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  CompanionAudio,
  type CompanionTimeline,
  type HlsTimelineSource,
} from '../playbackCompanionAudio'
import type { PlaybackLifecycleMode } from '../playbackLifecycle'
import { detectIPadPlatform, detectIPhonePlatform } from '../platformDetection'

export interface PlaybackCompanionAudioInput {
  kind: string
  lifecycleMode: PlaybackLifecycleMode
  effectiveMediaUrl: string | undefined
  usesHlsJsMediaSource: boolean
  videoRef: MutableRefObject<HTMLVideoElement | null>
  hlsPlayerRef: MutableRefObject<HlsTimelineSource | null>
  companionRef: MutableRefObject<CompanionAudio | null>
  onPlayRejected: () => void
}

function resolveTimeline(kind: string, lifecycleMode: PlaybackLifecycleMode): CompanionTimeline {
  if (lifecycleMode === 'direct-video') {
    return 'same'
  }

  return kind === 'live' ? 'program-date-time' : 'same-after-start'
}

/** Background playback on iPhone and iPad (requirements.md 6). */
export function usePlaybackCompanionAudio({
  kind,
  lifecycleMode,
  effectiveMediaUrl,
  usesHlsJsMediaSource,
  videoRef,
  hlsPlayerRef,
  companionRef,
  onPlayRejected,
}: PlaybackCompanionAudioInput) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [unavailableUrl, setUnavailableUrl] = useState<string | null>(null)
  const [isApplePlatform] = useState(() => detectIPhonePlatform() || detectIPadPlatform())
  // Stays true while the media URL is being replaced: iOS grants sound to the element the user
  // started, so the same <audio> has to be kept for the restarted stream.
  const isAudioMounted =
    isApplePlatform && (lifecycleMode === 'direct-video' || lifecycleMode === 'hls-api')
  const isActive =
    isAudioMounted &&
    effectiveMediaUrl !== undefined &&
    effectiveMediaUrl !== unavailableUrl &&
    (lifecycleMode === 'direct-video' || kind !== 'live' || usesHlsJsMediaSource)
  const onPlayRejectedRef = useRef(onPlayRejected)

  useEffect(() => {
    onPlayRejectedRef.current = onPlayRejected
  })

  // A layout effect, so that the video is muted before it can start to play by itself.
  useLayoutEffect(() => {
    const audio = audioRef.current
    const video = videoRef.current
    if (!isActive || audio === null || video === null) {
      return
    }

    const companion = new CompanionAudio({
      video,
      audio,
      timeline: resolveTimeline(kind, lifecycleMode),
      getHls: () => hlsPlayerRef.current,
      onPlayRejected: () => {
        onPlayRejectedRef.current()
      },
      onUnavailable: () => {
        console.warn('background audio is unavailable', audio.error)
        setUnavailableUrl(effectiveMediaUrl)
      },
    })
    companionRef.current = companion
    audio.src = effectiveMediaUrl

    return () => {
      companionRef.current = null
      companion.detach()
      audio.removeAttribute('src')
      audio.load()
    }
  }, [companionRef, effectiveMediaUrl, hlsPlayerRef, isActive, kind, lifecycleMode, videoRef])

  return { audioRef, isAudioMounted, isActive }
}
