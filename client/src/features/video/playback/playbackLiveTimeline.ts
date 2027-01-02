/** The members of an hls.js player the time mapping is read from. */
export interface HlsTimelineSource {
  readonly latestLevelDetails: {
    fragments: readonly {
      sn?: number | 'initSegment'
      start: number
      duration: number
      programDateTime: number | null
    }[]
  } | null
}

/**
 * The wall clock time (ms) of media time 0 in an hls.js player, null while no playlist is loaded,
 * or 'unsupported' when the playlist carries no dates.
 */
export function resolveHlsJsStartDate(
  hls: HlsTimelineSource | null,
  mediaTime: number,
): number | 'unsupported' | null {
  const fragments = hls?.latestLevelDetails?.fragments
  if (fragments === undefined || fragments.length === 0) {
    return null
  }
  const dated = fragments.filter((fragment) => fragment.programDateTime !== null)
  const fragment =
    dated.find(({ start, duration }) => mediaTime >= start && mediaTime < start + duration) ??
    dated.at(-1)

  return fragment === undefined
    ? 'unsupported'
    : (fragment.programDateTime as number) - fragment.start * 1000
}

function readStartDate(audio: HTMLAudioElement): number | null {
  // WebKit only; absent from the DOM typings.
  const date = (audio as HTMLAudioElement & { getStartDate?: () => Date }).getStartDate?.()
  const time = date?.getTime() ?? NaN

  return Number.isFinite(time) ? time : null
}

/**
 * Seconds to add to a time of a live video to get the time of the audio: each player's time starts
 * at the first playlist it loaded, so they are matched through EXT-X-PROGRAM-DATE-TIME. Null while
 * it is unknown, 'unsupported' when the playlist carries no dates.
 */
export function resolveLiveAudioOffset(
  hls: HlsTimelineSource | null,
  videoTime: number,
  audio: HTMLAudioElement,
): number | 'unsupported' | null {
  const videoStart = resolveHlsJsStartDate(hls, videoTime)
  if (typeof videoStart !== 'number') {
    return videoStart
  }
  const audioStart = readStartDate(audio)

  return audioStart === null ? null : (videoStart - audioStart) / 1000
}

function formatDate(time: number | 'unsupported' | null): string {
  return typeof time === 'number' ? new Date(time).toISOString().slice(11, 23) : '?'
}

function formatEnd(ranges: TimeRanges): string {
  return ranges.length === 0 ? '?' : ranges.end(ranges.length - 1).toFixed(3)
}

/**
 * Where each element counts its time from and how far it has loaded, sent with the diagnostics to
 * find where a wrong offset comes from (requirements.md 9.4).
 */
export function describeLiveTimeline(
  hls: HlsTimelineSource | null,
  video: HTMLVideoElement,
  audio: HTMLAudioElement,
): string {
  const fragment = hls?.latestLevelDetails?.fragments.find(
    ({ start, duration }) => video.currentTime >= start && video.currentTime < start + duration,
  )
  const { seekable } = audio

  return [
    `v起点${formatDate(resolveHlsJsStartDate(hls, video.currentTime))}`,
    `a起点${formatDate(readStartDate(audio))}`,
    `v${video.currentTime.toFixed(3)}/${formatEnd(video.buffered)}`,
    `a${audio.currentTime.toFixed(3)}/${formatEnd(audio.buffered)}`,
    `v断片${fragment === undefined ? '?' : `${String(fragment.sn)}@${fragment.start.toFixed(3)}`}`,
    `a範囲${seekable.length === 0 ? '?' : `${seekable.start(0).toFixed(3)}-${formatEnd(seekable)}`}`,
  ].join(' ')
}
