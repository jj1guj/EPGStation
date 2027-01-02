import type { MutableRefObject } from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CompanionAudio } from '../playbackCompanionAudio'
import { withStartFragment } from '../lib/playbackShellSupport'
import type { PlaybackLifecycleMode } from '../playbackLifecycle'
import {
  describeLiveTimeline,
  LiveAudioSegmentDates,
  resolveLiveAudioOffset,
  type HlsTimelineSource,
} from '../playbackLiveTimeline'
import {
  readCompanionLeads,
  RecordedCompanionAudio,
  saveCompanionLeads,
} from '../playbackRecordedCompanionAudio'
import { readOutputDelay, subscribeOutputDelay } from '../playbackOutputDelay'
import { detectIPadPlatform, detectIPhonePlatform } from '../platformDetection'

/** Carries the sound in an audio element. */
export type PlaybackCompanion = CompanionAudio | RecordedCompanionAudio

export interface PlaybackCompanionAudioInput {
  kind: string
  lifecycleMode: PlaybackLifecycleMode
  effectiveMediaUrl: string | undefined
  audioPlaylistUrl: string | undefined
  usesHlsJsMediaSource: boolean
  /** Where a recording played directly is loaded from (requirements.md 7.4). */
  startSeconds?: number | null
  videoRef: MutableRefObject<HTMLVideoElement | null>
  hlsPlayerRef: MutableRefObject<HlsTimelineSource | null>
  companionRef: MutableRefObject<PlaybackCompanion | null>
  onPlayRejected: () => void
}

const learnedLeads = readCompanionLeads()

/** The sound alone, so that the picture is not loaded twice (null for other media). */
function resolveAudioOnlyUrl(mediaUrl: string): string | null {
  return /\/videos\/\d+$/.test(mediaUrl) ? `${mediaUrl}/audio` : null
}

/** Background playback on iPhone and iPad (requirements.md 6). */
export function usePlaybackCompanionAudio({
  kind,
  lifecycleMode,
  effectiveMediaUrl,
  audioPlaylistUrl,
  usesHlsJsMediaSource,
  startSeconds = null,
  videoRef,
  hlsPlayerRef,
  companionRef,
  onPlayRejected,
}: PlaybackCompanionAudioInput) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [unavailableUrl, setUnavailableUrl] = useState<string | null>(null)
  const [isWaiting, setIsWaiting] = useState(false)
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
  /** The video goes on alone once it has its sound back. */
  const shouldResumeVideoRef = useRef(false)

  useEffect(() => {
    onPlayRejectedRef.current = onPlayRejected
  })

  // A layout effect, so that the video is muted before it can start to play by itself.
  useLayoutEffect(() => {
    const audio = audioRef.current
    const video = videoRef.current
    if (!isActive || audio === null || video === null) {
      if (shouldResumeVideoRef.current) {
        shouldResumeVideoRef.current = false
        void video?.play().catch(() => {
          onPlayRejectedRef.current()
        })
      }
      return
    }

    const common = {
      video,
      audio,
      getOutputDelay: readOutputDelay,
      onPlayRejected: () => {
        onPlayRejectedRef.current()
      },
    }
    const giveUp = () => {
      console.warn('background audio is unavailable', audio.error)
      setUnavailableUrl(effectiveMediaUrl)
    }
    let audioUrl = audioPlaylistUrl ?? effectiveMediaUrl
    let companion: PlaybackCompanion
    if (lifecycleMode === 'direct-video') {
      const audioOnlyUrl = resolveAudioOnlyUrl(effectiveMediaUrl)
      audioUrl = withStartFragment(audioOnlyUrl ?? effectiveMediaUrl, startSeconds)
      let isAudioOnly = audioOnlyUrl !== null
      const recorded = new RecordedCompanionAudio({
        ...common,
        leads: learnedLeads,
        onWaitingChange: setIsWaiting,
        onLeadsLearned: () => {
          saveCompanionLeads(learnedLeads)
        },
        onUnavailable: () => {
          const wasPlaying = !audio.paused || !video.paused
          if (isAudioOnly) {
            isAudioOnly = false
            audio.src = withStartFragment(effectiveMediaUrl, startSeconds)
            if (wasPlaying) {
              recorded.restart()
            }
            return
          }
          shouldResumeVideoRef.current = wasPlaying
          giveUp()
        },
      })
      companion = recorded
    } else {
      let isAudioOnly = audioPlaylistUrl !== undefined
      // Safari rounds the start date of the audio; the audio playlist tells it to the ms.
      const audioSegmentDates =
        kind === 'live' && audioPlaylistUrl !== undefined
          ? new LiveAudioSegmentDates(audioPlaylistUrl)
          : undefined
      const hls = new CompanionAudio({
        ...common,
        ...(kind === 'live'
          ? {
              timeline: 'offset' as const,
              getAudioOffset: () =>
                resolveLiveAudioOffset(
                  hlsPlayerRef.current,
                  video.currentTime,
                  audio,
                  isAudioOnly ? audioSegmentDates?.read(audio) : undefined,
                ),
              describeTimeline: () => describeLiveTimeline(hlsPlayerRef.current, video, audio),
            }
          : { timeline: 'same-after-start' as const }),
        onUnavailable: (reason) => {
          if (isAudioOnly && reason !== 'timeline') {
            isAudioOnly = false
            audio.src = effectiveMediaUrl
            hls.restart()
            return
          }
          shouldResumeVideoRef.current = !audio.paused || !video.paused
          giveUp()
        },
      })
      companion = hls
    }
    companionRef.current = companion
    audio.src = audioUrl
    // A new delay of the sound output is matched by moving both to where the sound is heard.
    const stopDelayChanges = subscribeOutputDelay(() => {
      companion.seek(companion.currentTime)
    })

    return () => {
      stopDelayChanges()
      companionRef.current = null
      companion.detach()
      audio.removeAttribute('src')
      audio.load()
    }
  }, [
    audioPlaylistUrl,
    companionRef,
    effectiveMediaUrl,
    hlsPlayerRef,
    isActive,
    kind,
    lifecycleMode,
    startSeconds,
    videoRef,
  ])

  return { audioRef, isAudioMounted, isActive, isWaiting }
}
