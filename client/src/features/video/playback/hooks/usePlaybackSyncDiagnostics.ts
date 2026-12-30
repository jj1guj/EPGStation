import { useEffect, useState, type RefObject } from 'react'
import type { CompanionDiagnostics } from '../playbackCompanionAudio'

const READ_INTERVAL_MS = 250

export interface SyncDiagnosticsSource {
  diagnostics: () => CompanionDiagnostics
}

/** `+0.35s 無音 v4/a4`: the drift of the audio, the correction under way and the ready states. */
export function formatSyncDiagnostics({
  drift,
  state,
  videoReadyState,
  audioReadyState,
}: CompanionDiagnostics): string {
  const seconds = Number.isFinite(drift) ? `${drift >= 0 ? '+' : ''}${drift.toFixed(2)}s` : '?s'

  return [seconds, state, `v${videoReadyState}/a${audioReadyState}`]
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
): string | null {
  const [text, setText] = useState<string | null>(null)

  useEffect(() => {
    if (!isActive) {
      return
    }
    const timerId = setInterval(() => {
      const companion = companionRef.current
      setText(companion === null ? null : formatSyncDiagnostics(companion.diagnostics()))
    }, READ_INTERVAL_MS)

    return () => {
      clearInterval(timerId)
    }
  }, [companionRef, isActive])

  return isActive ? text : null
}
