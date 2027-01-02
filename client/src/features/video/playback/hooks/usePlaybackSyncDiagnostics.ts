import { useEffect, useState, type RefObject } from 'react'
import type { CompanionDiagnostics } from '../playbackCompanionAudio'

const READ_INTERVAL_MS = 250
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
 * How the audio element and the video stand while the audio carries the sound (requirements.md
 * 9.4), read every 250ms. Null while the video carries the sound.
 */
export function usePlaybackSyncDiagnostics(
  companionRef: RefObject<SyncDiagnosticsSource | null>,
  isActive: boolean,
  /** Where the diagnostics are sent every 5 seconds, to be read from the server's access log. */
  reportUrl?: string,
): string | null {
  const [text, setText] = useState<string | null>(null)

  useEffect(() => {
    if (!isActive) {
      return
    }
    let last: string | null = null
    let report: string | null = null
    const timerId = setInterval(() => {
      const companion = companionRef.current
      const diagnostics = companion === null ? null : companion.diagnostics()
      last = diagnostics === null ? null : formatSyncDiagnostics(diagnostics)
      report =
        last === null || diagnostics?.detail === undefined ? last : `${last} ${diagnostics.detail}`
      setText(last)
    }, READ_INTERVAL_MS)
    const reportTimerId = setInterval(() => {
      if (reportUrl !== undefined && report !== null) {
        const separator = reportUrl.includes('?') ? '&' : '?'
        void fetch(`${reportUrl}${separator}syncdiag=${encodeURIComponent(report)}`).catch(
          () => undefined,
        )
      }
    }, REPORT_INTERVAL_MS)

    return () => {
      clearInterval(timerId)
      clearInterval(reportTimerId)
    }
  }, [companionRef, isActive, reportUrl])

  return isActive ? text : null
}
