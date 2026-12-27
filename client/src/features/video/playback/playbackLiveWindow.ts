/** The part of a live HLS playlist the user can seek in, in media element time (seconds). */
export interface LiveSeekWindow {
  start: number
  end: number
}

/** The window a player reports. */
export interface ReportedLiveWindow extends LiveSeekWindow {
  /** True once the server has started to delete the oldest segments. */
  isSliding: boolean
}

/** The members of an hls.js player the rewind window is read from. */
export interface HlsLiveWindowSource {
  readonly latestLevelDetails: {
    live: boolean
    fragmentStart: number
    startSN: number
    targetduration: number
  } | null
  readonly liveSyncPosition: number | null
}

/**
 * Kept clear of the start of a sliding native HLS seekable range: the oldest segment is the next
 * one the server deletes, so seeking exactly to it can fail to load.
 */
const NATIVE_START_MARGIN_SECONDS = 3

function createWindow(
  oldest: number,
  end: number,
  isSliding: boolean,
  slidingMargin: number,
): ReportedLiveWindow | null {
  const start = isSliding ? oldest + slidingMargin : oldest

  return Number.isFinite(start) && Number.isFinite(end) && end > start
    ? { start, end, isSliding }
    : null
}

/**
 * hls.js does not slide the start of `video.seekable` with the playlist, so its own playlist
 * details are used. The end is liveSyncPosition rather than the playlist's end: playing from the
 * very end stalls until the next segment is published.
 *
 * @param playedEnd the newest position playback has shown to work. It is ahead of
 *   liveSyncPosition when playback began before the playlist held three segments.
 */
export function resolveHlsJsLiveWindow(
  source: HlsLiveWindowSource,
  playedEnd = -Infinity,
): ReportedLiveWindow | null {
  const details = source.latestLevelDetails
  const end = source.liveSyncPosition
  if (details === null || !details.live || end === null) {
    return null
  }

  return createWindow(
    details.fragmentStart,
    Math.max(end, playedEnd),
    details.startSN > 0,
    details.targetduration,
  )
}

export function resolveSeekableLiveWindow(
  seekable: TimeRanges,
  playedEnd = -Infinity,
): ReportedLiveWindow | null {
  if (seekable.length === 0) {
    return null
  }
  const last = seekable.length - 1

  const start = seekable.start(last)

  return createWindow(
    start,
    Math.max(seekable.end(last), playedEnd),
    start > 0,
    NATIVE_START_MARGIN_SECONDS,
  )
}

export function clampToLiveWindow(time: number, window: LiveSeekWindow): number {
  return Math.min(window.end, Math.max(window.start, time))
}

/** Longer than one segment, so that in a sliding playlist losing the oldest segment never makes the window shorter. */
const SEGMENT_SLACK_SECONDS = 5
const MAX_END_DRIFT_SECONDS = 4
/**
 * How far behind the live edge playback must be before it counts as rewound. A shorter window
 * offers nothing to rewind to.
 */
const LIVE_EDGE_TOLERANCE_SECONDS = 5

/**
 * Smooths the window a player reports. A live playlist moves in steps of one segment, which would
 * make the seek bar jump on every refresh: the end advances with real time instead, and the length
 * grows continuously with the playlist, then stays constant once old segments start to be dropped.
 */
export function createLiveWindowStabilizer(): (
  reported: ReportedLiveWindow | null,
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
    const usable = reported.isSliding ? available - SEGMENT_SLACK_SECONDS : available
    length = available < length ? usable : Math.max(length, usable)

    return length < LIVE_EDGE_TOLERANCE_SECONDS ? null : { start: end - length, end }
  }
}

/** Seconds behind the live edge, 0 while playback follows it. */
export function resolveLiveDelay(currentTime: number, window: LiveSeekWindow): number {
  const delay = window.end - clampToLiveWindow(currentTime, window)

  return delay < LIVE_EDGE_TOLERANCE_SECONDS ? 0 : delay
}
