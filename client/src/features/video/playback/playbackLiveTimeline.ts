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
  /**
   * The `EXT-X-PROGRAM-DATE-TIME` dates of the audio playlist, null while it is being read; left
   * out, the start date of the audio is used as it is.
   */
  audioSegmentDates?: readonly number[] | null,
): number | 'unsupported' | null {
  const videoStart = resolveHlsJsStartDate(hls, videoTime)
  if (typeof videoStart !== 'number') {
    return videoStart
  }
  const audioStart = readStartDate(audio)
  if (audioStart === null) {
    return null
  }
  const start =
    audioSegmentDates === undefined ? audioStart : snapStartDate(audioStart, audioSegmentDates)

  return start === null ? null : (videoStart - start) / 1000
}

/** Half of the second Safari rounds the start date of the audio to. */
const ROUNDED_START_DATE_MS = 500

/**
 * iPhone Safari rounds `getStartDate()` to the second (requirements.md 6.5): a date on the second
 * is moved to the date of the audio fragment within half a second. Null while the audio playlist is
 * being read.
 */
function snapStartDate(date: number, segmentDates: readonly number[] | null): number | null {
  if (date % 1000 !== 0) {
    return date
  }
  if (segmentDates === null) {
    return null
  }
  const nearest = segmentDates.find(
    (segmentDate) => Math.abs(segmentDate - date) <= ROUNDED_START_DATE_MS,
  )

  return nearest ?? date
}

/** The `EXT-X-PROGRAM-DATE-TIME` dates of a media playlist, in ms. */
export function parsePlaylistDates(playlist: string): number[] {
  const dates: number[] = []
  for (const line of playlist.split('\n')) {
    if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
      // ffmpeg writes the zone as `+0900`, which Safari does not parse.
      const text = line
        .slice('#EXT-X-PROGRAM-DATE-TIME:'.length)
        .trim()
        .replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
      const date = Date.parse(text)
      if (Number.isFinite(date)) {
        dates.push(date)
      }
    }
  }

  return dates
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

/** The audio playlist is read again no sooner than this while it is older than the audio. */
const AUDIO_PLAYLIST_RELOAD_MS = 2000

/**
 * The `EXT-X-PROGRAM-DATE-TIME` dates of the live audio playlist, to move the start date Safari
 * rounds to the second (requirements.md 6.5). Read once, and again while the playlist read is older
 * than the fragment the audio started at.
 */
export class LiveAudioSegmentDates {
  private dates: number[] | null = null
  private isLoading = false
  private loadedAt = Number.NEGATIVE_INFINITY

  constructor(
    private readonly url: string,
    private readonly fetcher: (url: string) => Promise<Response> = (url) => fetch(url),
  ) {
    this.load()
  }

  /** The dates, null until the playlist is first read; empty when it cannot be read. */
  read(audio: HTMLAudioElement): readonly number[] | null {
    const { dates } = this
    const start = readStartDate(audio)
    const last = dates?.at(-1)
    if (
      dates !== null &&
      last !== undefined &&
      start !== null &&
      start % 1000 === 0 &&
      start > last - ROUNDED_START_DATE_MS &&
      !dates.some((date) => Math.abs(date - start) <= ROUNDED_START_DATE_MS) &&
      performance.now() - this.loadedAt >= AUDIO_PLAYLIST_RELOAD_MS
    ) {
      this.load()
    }

    return dates
  }

  private load(): void {
    if (this.isLoading) {
      return
    }
    this.isLoading = true
    this.loadedAt = performance.now()
    void this.fetcher(this.url)
      .then((response) => response.text())
      .then(
        (playlist) => {
          this.dates = parsePlaylistDates(playlist)
        },
        () => {
          this.dates ??= []
        },
      )
      .finally(() => {
        this.isLoading = false
      })
  }
}
