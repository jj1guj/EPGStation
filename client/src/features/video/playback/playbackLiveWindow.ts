/** The part of a live HLS playlist the user can seek in, in media element time (seconds). */
export interface LiveSeekWindow {
  start: number
  end: number
}

/** The members of an hls.js player the rewind window is read from. */
export interface HlsLiveWindowSource {
  readonly latestLevelDetails: {
    live: boolean
    fragmentStart: number
    targetduration: number
  } | null
  readonly liveSyncPosition: number | null
}

/**
 * Kept clear of the start of a native HLS seekable range: the oldest segment is the next one the
 * server deletes, so seeking exactly to it can fail to load.
 */
const NATIVE_START_MARGIN_SECONDS = 3

function createWindow(start: number, end: number): LiveSeekWindow | null {
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : null
}

/**
 * hls.js does not slide the start of `video.seekable` with the playlist, so its own playlist
 * details are used. The end is liveSyncPosition rather than the playlist's end: playing from the
 * very end stalls until the next segment is published.
 */
export function resolveHlsJsLiveWindow(source: HlsLiveWindowSource): LiveSeekWindow | null {
  const details = source.latestLevelDetails
  const end = source.liveSyncPosition
  if (details === null || !details.live || end === null) {
    return null
  }

  return createWindow(details.fragmentStart + details.targetduration, end)
}

export function resolveSeekableLiveWindow(seekable: TimeRanges): LiveSeekWindow | null {
  if (seekable.length === 0) {
    return null
  }
  const last = seekable.length - 1

  return createWindow(seekable.start(last) + NATIVE_START_MARGIN_SECONDS, seekable.end(last))
}

export function clampToLiveWindow(time: number, window: LiveSeekWindow): number {
  return Math.min(window.end, Math.max(window.start, time))
}

const MIN_WINDOW_SECONDS = 10
/** Longer than one segment, so losing the oldest segment never makes the window shorter. */
const SEGMENT_SLACK_SECONDS = 5
const MAX_END_DRIFT_SECONDS = 4

/**
 * Smooths the window a player reports. A live playlist moves in steps of one segment, which would
 * make the seek bar jump on every refresh: the end advances with real time instead, and the length
 * grows continuously with the playlist, then stays constant once old segments start to be dropped.
 */
export function createLiveWindowStabilizer(): (
  reported: LiveSeekWindow | null,
  nowMs: number,
) => LiveSeekWindow | null {
  let last: { end: number; atMs: number } | null = null
  let length = 0

  return (reported, nowMs) => {
    if (reported === null) {
      last = null
      length = 0
      return null
    }
    const expectedEnd = last === null ? reported.end : last.end + (nowMs - last.atMs) / 1000
    const end =
      Math.abs(expectedEnd - reported.end) > MAX_END_DRIFT_SECONDS ? reported.end : expectedEnd
    last = { end, atMs: nowMs }

    const available = end - reported.start
    length =
      available < length
        ? available - SEGMENT_SLACK_SECONDS
        : Math.max(length, available - SEGMENT_SLACK_SECONDS)

    return length < MIN_WINDOW_SECONDS ? null : { start: end - length, end }
  }
}

/** How far behind the live edge playback must be before it counts as rewound. */
const LIVE_EDGE_TOLERANCE_SECONDS = 5

/** Seconds behind the live edge, 0 while playback follows it. */
export function resolveLiveDelay(currentTime: number, window: LiveSeekWindow): number {
  const delay = window.end - clampToLiveWindow(currentTime, window)

  return delay < LIVE_EDGE_TOLERANCE_SECONDS ? 0 : delay
}
