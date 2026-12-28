/** The members of an hls.js player the time mapping is read from. */
export interface HlsTimelineSource {
  readonly latestLevelDetails: {
    fragments: readonly { start: number; duration: number; programDateTime: number | null }[]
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
