import { useEffect, type RefObject } from 'react'
import type { CompanionDiagnostics } from '../playbackCompanionAudio'

const REPORT_INTERVAL_MS = 5000

export interface SyncDiagnosticsSource {
  diagnostics: () => CompanionDiagnostics
}

/**
 * `+0.35s 無音 v4/a4 表示遅れ0.18s 時刻差12.30s`: the drift of the audio, the correction under way,
 * the ready states, the lag of the picture on the screen and, for live, the offset of the audio.
 */
export function formatSyncDiagnostics({
  drift,
  state,
  videoReadyState,
  audioReadyState,
  pictureLag,
  offset,
}: CompanionDiagnostics): string {
  const seconds = Number.isFinite(drift) ? `${drift >= 0 ? '+' : ''}${drift.toFixed(2)}s` : '?s'

  return [
    seconds,
    state,
    `v${videoReadyState}/a${audioReadyState}`,
    `表示遅れ${pictureLag.toFixed(2)}s`,
    offset === null ? null : `時刻差${offset.toFixed(2)}s`,
  ]
    .filter((part) => part !== null)
    .join(' ')
}

/**
 * Sends how the audio element and the video stand while the audio carries the sound
 * (requirements.md 9.4) every 5 seconds, to be read from the server's access log. Nothing is
 * shown on the screen.
 */
export function usePlaybackSyncDiagnostics(
  companionRef: RefObject<SyncDiagnosticsSource | null>,
  isActive: boolean,
  reportUrl?: string,
): void {
  useEffect(() => {
    if (!isActive || reportUrl === undefined) {
      return
    }
    const timerId = setInterval(() => {
      const companion = companionRef.current
      if (companion === null) {
        return
      }
      const diagnostics = companion.diagnostics()
      const text = formatSyncDiagnostics(diagnostics)
      const report = diagnostics.detail === undefined ? text : `${text} ${diagnostics.detail}`
      const separator = reportUrl.includes('?') ? '&' : '?'
      void fetch(`${reportUrl}${separator}syncdiag=${encodeURIComponent(report)}`).catch(
        () => undefined,
      )
    }, REPORT_INTERVAL_MS)

    return () => {
      clearInterval(timerId)
    }
  }, [companionRef, isActive, reportUrl])
}
