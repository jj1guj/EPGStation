import type { LiveStreamConfig } from '@/app/serverApi'
import type {
  PlaybackStreamingType,
  RecordedStreamingFileType,
  RecordedStreamingType,
} from './playbackRoutes'

/** The qualities a player can switch between (requirements.md 8). */
export interface PlaybackQualityChoice {
  names: readonly string[]
  current: number
  onSelect: (mode: number) => void
}

/** The router state of a quality switch: where the new stream of a recording starts. */
export interface PlaybackQualitySwitchState {
  qualitySwitchSeconds: number
}

export function readQualitySwitchSeconds(state: unknown): number | null {
  const seconds = (state as Partial<PlaybackQualitySwitchState> | null)?.qualitySwitchSeconds

  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0 ? seconds : null
}

export function resolveLiveQualityNames(
  streamConfig: LiveStreamConfig | undefined,
  streamingType: PlaybackStreamingType,
): readonly string[] {
  const ts = streamConfig?.live?.ts
  if (streamingType === 'm2ts') {
    return ts?.m2ts?.map(({ name }) => name) ?? []
  }

  return ts?.[streamingType] ?? []
}

export function resolveRecordedQualityNames(
  streamConfig: LiveStreamConfig | undefined,
  fileType: RecordedStreamingFileType,
  streamingType: RecordedStreamingType,
): readonly string[] {
  return streamConfig?.recorded?.[fileType]?.[streamingType] ?? []
}

/** The same route with another `mode`. */
export function buildQualitySwitchPath(pathname: string, search: string, mode: number): string {
  const parameters = new URLSearchParams(search)
  parameters.delete('timestamp')
  parameters.set('mode', String(mode))

  return `${pathname}?${parameters.toString()}`
}
