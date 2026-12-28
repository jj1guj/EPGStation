import { getVideoPlayerStorage } from './lib/playbackShellSupport'

/** How far a recording has been watched on this device (requirements.md 7). */
export interface RecordedPlaybackPosition {
  videoFileId: number
  recordedId: number | null
  /** Seconds. */
  position: number
  /** Seconds, or 0 while it is unknown. */
  duration: number
  updatedAt: number
  /** The hash route of the player. */
  path: string
  /** Not offered on the dashboard until it is played again. */
  isDismissed: boolean
}

const STORAGE_KEY = 'RecordedPlaybackPositions'
const MAX_ENTRIES = 200
const MIN_POSITION_SECONDS = 30
const WATCHED_REMAINING_SECONDS = 60
const REWIND_SECONDS = 3

const listeners = new Set<() => void>()

function isStoredPosition(value: unknown): value is RecordedPlaybackPosition {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const entry = value as Record<keyof RecordedPlaybackPosition, unknown>

  return (
    Number.isSafeInteger(entry.videoFileId) &&
    (entry.recordedId === null || Number.isSafeInteger(entry.recordedId)) &&
    Number.isFinite(entry.position) &&
    Number.isFinite(entry.duration) &&
    Number.isFinite(entry.updatedAt) &&
    typeof entry.path === 'string' &&
    entry.path.startsWith('/recorded/') &&
    typeof entry.isDismissed === 'boolean'
  )
}

function parse(raw: string | null): RecordedPlaybackPosition[] {
  if (raw === null) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter(isStoredPosition) : []
  } catch {
    return []
  }
}

function readRaw(): string | null {
  try {
    return getVideoPlayerStorage()?.getItem(STORAGE_KEY) ?? null
  } catch {
    return null
  }
}

/** The entries are kept from the newest to the oldest. */
function write(entries: RecordedPlaybackPosition[]): void {
  try {
    getVideoPlayerStorage()?.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_ENTRIES)))
  } catch {
    return
  }
  listeners.forEach((listener) => {
    listener()
  })
}

/** Saves the position, or forgets it at the start and at the end of the recording. */
export function savePlaybackPosition({
  isInProgressRecording,
  ...entry
}: Omit<RecordedPlaybackPosition, 'updatedAt' | 'isDismissed'> & {
  isInProgressRecording: boolean
}): void {
  const entries = parse(readRaw())
  const others = entries.filter(({ videoFileId }) => videoFileId !== entry.videoFileId)
  const isWatched =
    !isInProgressRecording &&
    entry.duration > 0 &&
    entry.duration - entry.position < WATCHED_REMAINING_SECONDS
  if (entry.position >= MIN_POSITION_SECONDS && !isWatched) {
    write([{ ...entry, updatedAt: Date.now(), isDismissed: false }, ...others])
  } else if (others.length !== entries.length) {
    write(others)
  }
}

/** Where to start a recording that was watched before, or null. */
export function readResumeSeconds(videoFileId: number): number | null {
  const entry = parse(readRaw()).find((item) => item.videoFileId === videoFileId)

  return entry === undefined ? null : Math.max(0, Math.floor(entry.position - REWIND_SECONDS))
}

export function dismissPlaybackPosition(videoFileId: number): void {
  write(
    parse(readRaw()).map((entry) =>
      entry.videoFileId === videoFileId ? { ...entry, isDismissed: true } : entry,
    ),
  )
}

export function subscribePlaybackPositions(listener: () => void): () => void {
  listeners.add(listener)
  window.addEventListener('storage', listener)

  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

let latest: { raw: string | null; entry: RecordedPlaybackPosition | null } | null = null

/** The recording watched last, for `useSyncExternalStore`: the same object while nothing changed. */
export function readLatestPlaybackPosition(): RecordedPlaybackPosition | null {
  const raw = readRaw()
  if (latest?.raw !== raw) {
    const newest = parse(raw)[0]
    latest = { raw, entry: newest === undefined || newest.isDismissed ? null : newest }
  }

  return latest?.entry ?? null
}

/** The saved positions as stored, for `useSyncExternalStore`: unchanged while nothing changed. */
export function readPlaybackPositionsSnapshot(): string | null {
  return readRaw()
}

/**
 * How much of a recording was watched (0 to 1), from the file played last, or null when it is not
 * partly watched. `programSeconds` stands in for a length that is not known yet.
 */
export function readWatchedRatio(
  snapshot: string | null,
  recordedId: number,
  programSeconds: number,
): number | null {
  const entry = parse(snapshot).find((item) => item.recordedId === recordedId)
  const duration = entry !== undefined && entry.duration > 0 ? entry.duration : programSeconds
  if (entry === undefined || !(duration > 0)) {
    return null
  }

  return Math.min(1, Math.max(0, entry.position / duration))
}
