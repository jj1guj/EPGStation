import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react'
import type { ShellSnackbarState } from '@/app/AppShell'
import type { PlaybackStreamingType, RecordedStreamingFileType } from './playbackRoutes'
import {
  resolvePlaybackControlVisibility,
  resolveVolumeControlIcon,
  resolveVolumeControlLabel,
} from './playbackControls'
import type { PlaybackCompanion } from './hooks/usePlaybackCompanionAudio'
import { CompanionAudio } from './playbackCompanionAudio'
import { resolveLiveDelay } from './playbackLiveWindow'
import { resolveSubtitleRendererContract } from './playbackSettings'
import type { PlaybackSubtitleAdapter } from './playbackSubtitle'
import { detectMobilePlatform } from './platformDetection'
import { withStartFragment } from './lib/playbackShellSupport'
import { PlaybackControlsOverlay } from './components/PlaybackControlsOverlay'
import { PlaybackVideoElement } from './components/PlaybackVideoElement'
import { ResumeNotice } from './components/ResumeNotice'
import type { PlaybackSettingsView } from './components/PlaybackSettingsMenu'
import type { PlaybackQualityChoice } from './playbackQuality'
import { useLiveSeekWindow } from './hooks/useLiveSeekWindow'
import { usePlaybackCompanionAudio } from './hooks/usePlaybackCompanionAudio'
import { usePlaybackControlsVisibility } from './hooks/usePlaybackControlsVisibility'
import { usePlaybackFullscreen } from './hooks/usePlaybackFullscreen'
import { usePlaybackHlsLevels, type PlaybackHlsSwitchListener } from './hooks/usePlaybackHlsLevels'
import { usePlaybackLifecycle } from './hooks/usePlaybackLifecycle'
import { usePlaybackMediaElement } from './hooks/usePlaybackMediaElement'
import { usePlaybackMediaSession } from './hooks/usePlaybackMediaSession'
import { usePlaybackMediaSources } from './hooks/usePlaybackMediaSources'
import { usePlaybackResolution } from './hooks/usePlaybackResolution'
import {
  OUTPUT_DELAY_SECONDS,
  outputDelayName,
  readOutputDelay,
  saveOutputDelay,
  subscribeOutputDelay,
} from './playbackOutputDelay'
import {
  usePlaybackSyncDiagnostics,
  type SyncDiagnosticsSource,
} from './hooks/usePlaybackSyncDiagnostics'
import { usePlaybackSeek } from './hooks/usePlaybackSeek'
import { usePlaybackSubtitles } from './hooks/usePlaybackSubtitles'
import { usePlaybackVideoEvents } from './hooks/usePlaybackVideoEvents'
import { usePlaybackWakeLock } from './hooks/usePlaybackWakeLock'
import { usePlaybackWaitingStatus } from './hooks/usePlaybackWaitingStatus'
import {
  useRecordedPlaybackPosition,
  type RecordedPlaybackTarget,
} from './hooks/useRecordedPlaybackPosition'
import styles from './PlaybackPage.module.css'

export {
  PlaybackControlledError,
  PlaybackPendingState,
  PlaybackRouteShell,
  type PlaybackRouteShellProps,
} from './PlaybackRouteShell'

/** The player offers no subtitle button and never shows subtitles (requirements.md 12). */
const IS_SUBTITLE_ENABLED = false

const ignoreEvent = () => undefined

/** While an audio element carries the sound, these states are its own, not the video's. */
const SILENT_VIDEO_EVENTS = {
  onPause: ignoreEvent,
  onPlay: ignoreEvent,
  onTimeUpdate: ignoreEvent,
  onVolumeChange: ignoreEvent,
}

export interface PlaybackPlayerContainerProps {
  kind: string
  sourceKind?: string
  streamingType?: PlaybackStreamingType
  recordedFileType?: RecordedStreamingFileType | 'unknown'
  isInProgressRecording?: boolean
  mediaUrl?: string
  /** The program and channel names shown on the lock screen during background playback. */
  mediaTitle?: string
  mediaArtist?: string
  streamStartUrl?: string
  readinessUrl?: string
  recordedStreamDuration?: number
  /** The recording whose position is resumed and saved. */
  recordedTarget?: RecordedPlaybackTarget
  onSnackbar?: (snackbar: ShellSnackbarState) => void
  isForceEnableSubtitleStroke?: boolean
  initialControlsVisible?: boolean
  areControlsSuppressed?: boolean
  hideControlsUntilCanPlay?: boolean
  suppressCanPlayControlsVisible?: boolean
  showLifecycleError?: boolean
  viewportWidth?: number
  /** The qualities the player can switch to (requirements.md 8). */
  quality?: PlaybackQualityChoice
  /** The position of the media, in the times of the seek bar. */
  onTimeChange?: (seconds: number) => void
}

export function PlaybackPlayerContainer({
  kind,
  sourceKind,
  streamingType,
  recordedFileType = 'unknown',
  isInProgressRecording = false,
  mediaUrl,
  mediaTitle,
  mediaArtist,
  streamStartUrl,
  readinessUrl,
  recordedStreamDuration,
  recordedTarget,
  onSnackbar,
  isForceEnableSubtitleStroke = true,
  initialControlsVisible = true,
  areControlsSuppressed = false,
  hideControlsUntilCanPlay = false,
  suppressCanPlayControlsVisible = false,
  showLifecycleError = true,
  viewportWidth = 1440,
  quality,
  onTimeChange,
}: PlaybackPlayerContainerProps) {
  const [settingsView, setSettingsView] = useState<PlaybackSettingsView>('closed')
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const playerRef = useRef<HTMLElement | null>(null)
  const companionRef = useRef<PlaybackCompanion | null>(null)
  const subtitleAdapterRef = useRef<PlaybackSubtitleAdapter | null>(null)
  const [hasMountedVideoElement, setHasMountedVideoElement] = useState<boolean | null>(null)
  const assignVideoRef = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node
    setHasMountedVideoElement(node !== null)
  }, [])
  const lifecycle = usePlaybackLifecycle({
    kind,
    sourceKind,
    streamingType,
    recordedFileType,
    mediaUrl,
    streamStartUrl,
    readinessUrl,
    hasMountedVideoElement,
    onSnackbar,
  })
  const { lifecycleMode, lifecycleSnapshot, effectiveMediaUrl } = lifecycle
  // A recording played directly is loaded from where it was left (requirements.md 7.4).
  const directStartSeconds =
    lifecycleMode === 'direct-video' ? (recordedTarget?.resumeSeconds ?? null) : null
  const media = usePlaybackMediaElement({
    kind,
    videoRef,
    companionRef,
    isInProgressRecording,
    hideControlsUntilCanPlay,
    effectiveMediaUrl,
    lifecycleState: lifecycleSnapshot.state,
    recordedStreamDuration,
  })
  const isSubtitleRendererMounted =
    sourceKind === 'hls-stream' || streamingType === 'hls' || streamingType === 'm2tsll'
  const isMobilePlatform = useMemo(() => detectMobilePlatform(), [])
  const resolutionLabel = usePlaybackResolution(videoRef, hasMountedVideoElement)
  const fullscreen = usePlaybackFullscreen({ playerRef, videoRef, hasMountedVideoElement })
  const areControlsBlocked = areControlsSuppressed || media.areControlsWaitingForCanPlay
  const controls = usePlaybackControlsVisibility({
    initialControlsVisible,
    areControlsBlocked,
    isPaused: media.isPaused,
    isPausedRef: media.isPausedRef,
    isMobilePlatform,
  })
  const { hlsPlayerRef } = usePlaybackMediaSources({
    videoRef,
    subtitleAdapterRef,
    effectiveMediaUrl,
    usesHlsJsMediaSource: lifecycle.usesHlsJsMediaSource,
    usesMpegtsMediaSource: lifecycle.usesMpegtsMediaSource,
    isRecorded: kind !== 'live',
  })
  // A stream that carries several picture sizes switches them inside hls.js (requirements.md 8.6).
  // A fixed quality reloads the video alone, so the sound is matched to it again.
  const hlsSwitchListener = useMemo<PlaybackHlsSwitchListener>(() => {
    const companion = () => {
      const current = companionRef.current
      return current !== null && 'restartDriftCorrection' in current ? current : null
    }
    return {
      onSwitch: () => companion()?.restartDriftCorrection(),
      onSwitchPlaying: () => companion()?.videoReloaded(),
      onAutoSwitchPlaying: () => companion()?.pictureSwitched(),
    }
  }, [])
  const hlsQuality = usePlaybackHlsLevels(
    hlsPlayerRef,
    lifecycle.usesHlsJsMediaSource ? effectiveMediaUrl : undefined,
    hlsSwitchListener,
  )
  const isLiveHls = kind === 'live' && lifecycleMode === 'hls-api'
  const liveWindow = useLiveSeekWindow({
    enabled: isLiveHls && effectiveMediaUrl !== undefined,
    videoRef,
    hlsPlayerRef,
  })
  const subtitles = usePlaybackSubtitles({
    videoRef,
    subtitleAdapterRef,
    effectiveMediaUrl,
    isForceEnableSubtitleStroke,
    isSubtitleRendererMounted,
    isSubtitleEnabled: IS_SUBTITLE_ENABLED,
    lifecycleMode,
    lifecycleState: lifecycleSnapshot.state,
  })
  const subtitleContract = useMemo(
    () =>
      resolveSubtitleRendererContract({
        sourceKind:
          sourceKind === 'direct-video' ||
          sourceKind === 'direct-stream' ||
          sourceKind === 'hls-stream'
            ? sourceKind
            : undefined,
        streamingType,
        isForceEnableSubtitleStroke,
        isShowSubtitle: subtitles.subtitleSetting.isShowSubtitle,
        hasSubtitleTrack: subtitles.subtitleAdapterState.available,
      }),
    [
      isForceEnableSubtitleStroke,
      sourceKind,
      subtitles.subtitleAdapterState.available,
      streamingType,
      subtitles.subtitleSetting.isShowSubtitle,
    ],
  )
  const controlVisibility = useMemo(
    () =>
      resolvePlaybackControlVisibility({
        duration: media.effectiveDuration,
        currentTime: media.currentTime,
        isLive: kind === 'live',
        liveWindow,
        viewportWidth,
        isMobilePlatform,
        canLockOrientation: fullscreen.canLockOrientation,
        isPictureInPictureEnabled: fullscreen.isPictureInPictureEnabled,
        hasSubtitleTrack: IS_SUBTITLE_ENABLED && subtitleContract.hasSubtitleTrack,
      }),
    [
      fullscreen.canLockOrientation,
      fullscreen.isPictureInPictureEnabled,
      kind,
      liveWindow,
      media.currentTime,
      media.effectiveDuration,
      isMobilePlatform,
      subtitleContract.hasSubtitleTrack,
      viewportWidth,
    ],
  )
  const seek = usePlaybackSeek({
    kind,
    videoRef,
    companionRef,
    isPausedRef: media.isPausedRef,
    resumeAfterRestartRef: media.resumeAfterRestartRef,
    currentTime: media.currentTime,
    setCurrentTime: media.setCurrentTime,
    duration: media.duration,
    effectiveDuration: media.effectiveDuration,
    canSeek: controlVisibility.canSeek,
    liveWindow,
    activeBaseSeekSeconds: lifecycle.activeBaseSeekSeconds,
    activePlaybackStartUrl: lifecycle.activePlaybackStartUrl,
    restartPlaybackAt: lifecycle.restartPlaybackAt,
  })
  const position = useRecordedPlaybackPosition({
    target: recordedTarget,
    startsAtPosition: kind === 'recorded-streaming',
    ...(directStartSeconds !== null && {
      readFragmentStart: () => videoRef.current?.currentTime ?? 0,
    }),
    isInProgressRecording,
    currentTime: media.currentTime,
    duration: media.effectiveDuration,
    isPaused: media.isPaused,
    isSeekBarDragged: seek.pendingSeekTime !== null,
    setCurrentTime: media.setCurrentTime,
    seekTo: seek.commitSeekBarTime,
  })
  const handleAudioPause = () => {
    // The audio paused to wait for the video is not a pause of the user (requirements.md 6.4).
    const companion = companionRef.current
    if (companion instanceof CompanionAudio && companion.isAudioWaitingForVideo) {
      return
    }
    videoEvents.onPause()
  }
  const lostStreamId = lifecycleSnapshot.isLost === true ? lifecycleSnapshot.streamId : null
  const restartedLostStreamRef = useRef<typeof lostStreamId>(null)
  const { restartAtCurrentPosition } = seek
  useEffect(() => {
    // The snapshot of the lost stream stays until the new stream starts: restart only once.
    if (lostStreamId !== null && restartedLostStreamRef.current !== lostStreamId) {
      restartedLostStreamRef.current = lostStreamId
      restartAtCurrentPosition()
    }
  }, [lostStreamId, restartAtCurrentPosition])
  useEffect(() => {
    onTimeChange?.(media.currentTime)
  }, [media.currentTime, onTimeChange])
  const volumeLabel = resolveVolumeControlLabel({ volume: media.volume, muted: media.muted })
  const volumeIcon = resolveVolumeControlIcon({ volume: media.volume, muted: media.muted })
  const isLoading =
    lifecycleSnapshot.state === 'idle' ||
    lifecycleSnapshot.state === 'starting' ||
    lifecycleSnapshot.state === 'waiting'
  const isPlayerLoading = isLoading || media.isMediaElementLoading
  const waitingElapsedSeconds = usePlaybackWaitingStatus(lifecycleSnapshot.state)
  const { videoEvents, handleKeyDown } = usePlaybackVideoEvents({
    media,
    controls,
    subtitles,
    seek,
    fullscreen,
    areControlsBlocked,
    areControlsSuppressed,
    suppressCanPlayControlsVisible,
    shouldClearLoadingOnPlaybackEvent: streamingType !== 'm2tsll',
  })

  const {
    audioRef,
    isAudioMounted,
    isActive: isCompanionActive,
    isWaiting: isCompanionWaiting,
  } = usePlaybackCompanionAudio({
    kind,
    lifecycleMode,
    effectiveMediaUrl,
    audioPlaylistUrl: lifecycle.audioPlaylistUrl,
    usesHlsJsMediaSource: lifecycle.usesHlsJsMediaSource,
    startSeconds: directStartSeconds,
    videoRef,
    hlsPlayerRef,
    companionRef,
    onPlayRejected: videoEvents.onPause,
  })
  // How the audio and the video stand, shown next to the resolution (requirements.md 9.4).
  const syncDiagnosticsSourceRef = useMemo<RefObject<SyncDiagnosticsSource | null>>(
    () => ({
      get current() {
        const companion = companionRef.current
        return companion !== null && 'diagnostics' in companion ? companion : null
      },
    }),
    [],
  )
  const syncDiagnostics = usePlaybackSyncDiagnostics(
    syncDiagnosticsSourceRef,
    isCompanionActive,
    readinessUrl,
  )
  // The delay of the sound output, chosen in the settings (requirements.md 8.7).
  const outputDelay = useSyncExternalStore(subscribeOutputDelay, readOutputDelay)
  const audioDelay = useMemo<PlaybackQualityChoice | undefined>(
    () =>
      isCompanionActive
        ? {
            names: OUTPUT_DELAY_SECONDS.map(outputDelayName),
            current: (OUTPUT_DELAY_SECONDS as readonly number[]).indexOf(outputDelay),
            onSelect: (index) => {
              saveOutputDelay(OUTPUT_DELAY_SECONDS[index] ?? 0)
            },
          }
        : undefined,
    [isCompanionActive, outputDelay],
  )
  usePlaybackWakeLock(isCompanionActive && !media.isPaused)
  usePlaybackMediaSession({
    enabled: isCompanionActive,
    title: mediaTitle,
    artist: mediaArtist,
    isPaused: media.isPaused,
    isLive: kind === 'live',
    canSeek: controlVisibility.canSeek,
    currentTime: media.currentTime,
    duration: media.effectiveDuration,
    playbackRate: media.playbackRate,
    onPlay: media.play,
    onPause: media.pause,
    onSeekBy: seek.seekBy,
    onSeekTo: seek.commitSeekBarTime,
  })

  // A live HLS seek bar counts back from the live edge, with the thumb at the right end before
  // there is anything to rewind to.
  const seekBarRange = isLiveHls
    ? {
        seekBarMin: liveWindow === null ? -1 : liveWindow.start - liveWindow.end,
        seekBarMax: 0,
        seekBarValue: liveWindow === null ? 0 : -resolveLiveDelay(media.currentTime, liveWindow),
      }
    : { seekBarMin: 0, seekBarMax: media.effectiveDuration, seekBarValue: media.currentTime }

  return (
    <section
      aria-label="プレイヤー"
      className={styles.playerContainer}
      data-controls-visible={String(
        (controls.controlsVisible || settingsView !== 'closed') && !areControlsBlocked,
      )}
      data-cursor-hidden={String(controls.isCursorHidden)}
      data-fullscreen-fallback={String(fullscreen.isFullscreenFallback)}
      data-force-landscape={String(fullscreen.isFullscreen && fullscreen.forcesLandscapeInPortrait)}
      data-fullscreen-state={fullscreen.isFullscreen ? 'fullscreen' : 'inline'}
      data-playback-kind={kind}
      data-playback-lifecycle-mode={lifecycleMode}
      data-playback-lifecycle-state={lifecycleSnapshot.state}
      data-playback-media-url={effectiveMediaUrl}
      data-playback-playlist-url={lifecycleSnapshot.playlistUrl}
      data-playback-readiness-url={readinessUrl}
      data-recorded-stream-duration={
        recordedStreamDuration === undefined ? undefined : String(recordedStreamDuration)
      }
      data-playback-source-kind={sourceKind}
      data-playback-stream-id={lifecycleSnapshot.streamId}
      data-playback-stream-start-url={lifecycle.activeHlsStartUrl}
      data-playback-synthetic-timeupdates={media.syntheticTimeupdateCount}
      data-subtitle-adapter-kind={subtitles.subtitleAdapterState.kind}
      data-subtitle-renderer-kind={subtitleContract.rendererKind}
      data-subtitle-renderer-mounted={String(subtitleContract.rendererMounted)}
      data-subtitle-stroke-enabled={String(subtitleContract.strokeEnabled)}
      data-subtitle-visible={String(subtitleContract.isShowSubtitle)}
      data-testid="video-player-container"
      onKeyDown={handleKeyDown}
      onMouseLeave={controls.handleMouseLeave}
      onMouseMove={controls.handleMouseMove}
      onPointerDown={controls.handlePointerDown}
      onPointerMove={controls.handlePointerMove}
      onPointerUp={controls.handlePointerUp}
      ref={playerRef}
      tabIndex={0}
    >
      <PlaybackVideoElement
        assignVideoRef={assignVideoRef}
        src={withStartFragment(lifecycle.videoElementSrc, directStartSeconds)}
        {...videoEvents}
        {...(isCompanionActive ? SILENT_VIDEO_EVENTS : undefined)}
        onLoadedMetadata={() => {
          videoEvents.onLoadedMetadata()
          position.handleLoadedMetadata()
        }}
      />
      {isAudioMounted ? (
        <audio
          ref={audioRef}
          preload="auto"
          {...(isCompanionActive
            ? {
                onPause: handleAudioPause,
                onPlay: videoEvents.onPlay,
                onTimeUpdate: videoEvents.onTimeUpdate,
                onVolumeChange: videoEvents.onVolumeChange,
              }
            : undefined)}
        />
      ) : undefined}
      {resolutionLabel === null ? undefined : (
        <div className={styles.resolutionLabel} data-testid="playback-resolution">
          {syncDiagnostics === null ? resolutionLabel : `${resolutionLabel} ${syncDiagnostics}`}
        </div>
      )}
      {isPlayerLoading || isCompanionWaiting ? (
        <div
          aria-label="読み込み中"
          className={styles.loadingIndicator}
          data-testid="playback-loading-indicator"
        />
      ) : undefined}
      {isPlayerLoading || isCompanionWaiting ? (
        <div
          aria-hidden="true"
          className={styles.legacyLoadingSpinner}
          data-testid="playback-legacy-loading-spinner"
        />
      ) : undefined}
      {lifecycleSnapshot.state === 'waiting' ? (
        <div
          aria-live="polite"
          className={styles.waitingStatus}
          data-testid="playback-waiting-status"
        >
          {`配信準備中… (${waitingElapsedSeconds}秒)`}
        </div>
      ) : undefined}
      {!showLifecycleError || lifecycleSnapshot.errorMessage === null ? undefined : (
        <div className={styles.lifecycleError} data-testid="playback-lifecycle-error">
          {lifecycleSnapshot.errorMessage}
        </div>
      )}
      {position.resumedSeconds === null ? undefined : (
        <ResumeNotice seconds={position.resumedSeconds} onStartOver={position.startOver} />
      )}
      {(controls.controlsVisible || seek.pendingSeekTime !== null || settingsView !== 'closed') &&
      !isPlayerLoading &&
      !areControlsBlocked ? (
        <PlaybackControlsOverlay
          controlVisibility={controlVisibility}
          subtitleContract={subtitleContract}
          isFullscreen={fullscreen.isFullscreen}
          isPaused={media.isPaused}
          playbackRate={media.playbackRate}
          volume={media.volume}
          volumeLabel={volumeLabel}
          volumeIcon={volumeIcon}
          {...seekBarRange}
          pendingSeekTime={seek.pendingSeekTime}
          rangeSeekElementRef={seek.rangeSeekElementRef}
          onRotateScreen={fullscreen.rotateScreen}
          onSeekBy={seek.seekBy}
          onSeekToLiveEdge={seek.seekToLiveEdge}
          onTogglePlay={media.togglePlay}
          onSetPlaybackRate={media.setVideoPlaybackRate}
          onPreviewSeekBarTime={seek.previewSeekBarTime}
          onCommitSeekBarTime={seek.commitSeekBarTime}
          onCancelSeekBarPreview={seek.clearPendingSeek}
          onToggleMute={media.toggleMute}
          onVolumeInput={media.setVolumeFromInput}
          onToggleSubtitle={subtitles.toggleSubtitle}
          onEnterPictureInPicture={fullscreen.enterPictureInPicture}
          onToggleFullscreen={fullscreen.toggleFullscreen}
          quality={hlsQuality ?? quality}
          audioDelay={audioDelay}
          settingsView={settingsView}
          onSettingsViewChange={setSettingsView}
        />
      ) : undefined}
    </section>
  )
}
