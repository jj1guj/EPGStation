import type { MutableRefObject } from 'react'
import { useEffect, useRef } from 'react'
import Hls from 'hls.js'
import Mpegts from 'mpegts.js'
import { attachHlsBandwidth, readHlsBandwidth } from '../playbackHlsBandwidth'
import { GrowingPlaylistLoader, PrefetchedPlaylistLoader } from '../playbackHlsPlaylist'
import { whenLiveStartCushioned } from '../playbackLiveStartCushion'
import { attachHlsRecovery } from '../playbackHlsRecovery'
import type { PlaybackSubtitleAdapter } from '../playbackSubtitle'
import {
  attachHlsSubtitleMetadataBridge,
  attachMpegtsSubtitleMetadataBridge,
  type HlsMetadataEventSource,
} from '../playbackStreamMetadata'

/**
 * A recording keeps minutes of what comes next, so that a slow moment of the connection does not
 * stop it. The server writes its playlist while it converts, so the start has to be given, and
 * the playlist is read again often enough to find what has been converted (requirements.md 3.17).
 */
const RECORDED_BUFFER = {
  startPosition: 0,
  pLoader: GrowingPlaylistLoader,
  maxBufferLength: 180,
  maxMaxBufferLength: 600,
  maxBufferSize: 200 * 1000 * 1000,
  backBufferLength: 90,
}

export interface PlaybackMediaSourcesInput {
  videoRef: MutableRefObject<HTMLVideoElement | null>
  subtitleAdapterRef: MutableRefObject<PlaybackSubtitleAdapter | null>
  effectiveMediaUrl: string | undefined
  usesHlsJsMediaSource: boolean
  usesMpegtsMediaSource: boolean
  /** A recording: loaded far ahead, from its start. */
  isRecorded?: boolean
}

export function usePlaybackMediaSources({
  videoRef,
  subtitleAdapterRef,
  effectiveMediaUrl,
  usesHlsJsMediaSource,
  usesMpegtsMediaSource,
  isRecorded = false,
}: PlaybackMediaSourcesInput) {
  const hlsPlayerRef = useRef<Hls | null>(null)
  const mpegtsPlayerRef = useRef<ReturnType<typeof Mpegts.createPlayer> | null>(null)

  useEffect(() => {
    const video = videoRef.current
    if (!usesHlsJsMediaSource || video === null || effectiveMediaUrl === undefined) {
      hlsPlayerRef.current?.destroy()
      hlsPlayerRef.current = null
      return
    }

    // Starts at a quality this connection is likely to carry (requirements.md 3.15).
    const hls = new Hls({
      abrEwmaDefaultEstimate: readHlsBandwidth(),
      // Whole fragments only: handed over in pieces, a first keyframe that does not fit in the
      // first piece counts as missing, and hls.js loads the fragment before it as well
      // (requirements.md 3.16).
      progressive: false,
      // Playlists read ahead when the stream got ready (requirements.md 3.18).
      pLoader: PrefetchedPlaylistLoader,
      ...(isRecorded && RECORDED_BUFFER),
    })
    hlsPlayerRef.current = hls
    // A live stream waits for room behind its newest fragment before it starts (requirements.md
    // 3.20), so the element must not start by itself as soon as it has data.
    const wasAutoplay = video.autoplay
    if (!isRecorded) {
      video.autoplay = false
    }
    const detachSubtitleBridge = attachHlsSubtitleMetadataBridge({
      hls: hls as unknown as HlsMetadataEventSource,
      getSubtitleAdapter: () => subtitleAdapterRef.current,
    })
    const detachRecovery = attachHlsRecovery(hls, video)
    attachHlsBandwidth(hls)
    hls.attachMedia(video)
    hls.loadSource(effectiveMediaUrl)
    let stopCushionWait = () => undefined as void
    hls.once(Hls.Events.MANIFEST_PARSED, () => {
      const play = () => {
        void video.play().catch((error: unknown) => {
          console.warn('video.play() failed', error)
        })
      }
      if (isRecorded) {
        play()
        return
      }
      stopCushionWait = whenLiveStartCushioned(hls, play)
    })

    return () => {
      stopCushionWait()
      video.autoplay = wasAutoplay
      detachSubtitleBridge()
      detachRecovery()
      hls.destroy()
      // React always runs this cleanup before this effect can run again for a new hls
      // instance, and hlsPlayerRef is only ever written inside this effect -- so it is
      // always still this closure's own `hls` here.
      hlsPlayerRef.current = null
    }
  }, [effectiveMediaUrl, isRecorded, subtitleAdapterRef, usesHlsJsMediaSource, videoRef])

  useEffect(() => {
    const video = videoRef.current
    if (!usesMpegtsMediaSource || video === null || effectiveMediaUrl === undefined) {
      mpegtsPlayerRef.current?.destroy()
      mpegtsPlayerRef.current = null
      return
    }

    const player = Mpegts.createPlayer(
      {
        type: 'mse',
        isLive: true,
        url: effectiveMediaUrl,
      },
      {
        enableWorker: true,
        liveBufferLatencyChasing: true,
        liveBufferLatencyMinRemain: 1,
        liveBufferLatencyMaxLatency: 2,
      },
    )
    mpegtsPlayerRef.current = player
    const detachSubtitleBridge = attachMpegtsSubtitleMetadataBridge({
      player,
      getSubtitleAdapter: () => subtitleAdapterRef.current,
    })
    player.attachMediaElement(video)
    player.load()
    void player.play()

    return () => {
      detachSubtitleBridge()
      player.pause()
      player.unload()
      player.destroy()
      // See the equivalent comment in the HLS effect above: mpegtsPlayerRef is only
      // ever written inside this effect, so it is always still this closure's `player`.
      mpegtsPlayerRef.current = null
    }
  }, [effectiveMediaUrl, subtitleAdapterRef, usesMpegtsMediaSource, videoRef])

  return { hlsPlayerRef }
}
