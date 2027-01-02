import { describe, expect, it, vi } from 'vitest'
import {
  describeLiveTimeline,
  LiveAudioSegmentDates,
  parsePlaylistDates,
  resolveHlsJsStartDate,
  resolveLiveAudioOffset,
} from '@/features/video/playback/playbackLiveTimeline'

const PDT = 1_700_000_000_000

describe('resolveHlsJsStartDate', () => {
  it('uses the fragment being played, else the newest dated one', () => {
    const hls = {
      latestLevelDetails: {
        fragments: [
          { start: 0, duration: 3, programDateTime: PDT },
          { start: 3, duration: 3, programDateTime: PDT + 3100 },
        ],
      },
    }
    expect(resolveHlsJsStartDate(hls, 1)).toBe(PDT)
    expect(resolveHlsJsStartDate(hls, 4)).toBe(PDT + 100)
    expect(resolveHlsJsStartDate(hls, 99)).toBe(PDT + 100)
  })

  it('tells a missing playlist from one without dates', () => {
    expect(resolveHlsJsStartDate(null, 0)).toBeNull()
    expect(resolveHlsJsStartDate({ latestLevelDetails: null }, 0)).toBeNull()
    expect(
      resolveHlsJsStartDate(
        { latestLevelDetails: { fragments: [{ start: 0, duration: 3, programDateTime: null }] } },
        0,
      ),
    ).toBe('unsupported')
  })
})

describe('[AC 6.5] resolveLiveAudioOffset', () => {
  const hls = (programDateTime: number | null) => ({
    latestLevelDetails: { fragments: [{ start: 0, duration: 3, programDateTime }] },
  })
  const audio = (startDate?: number) =>
    Object.assign(document.createElement('audio'), {
      getStartDate: () => new Date(startDate ?? NaN),
    })

  it('is the time between the starts of the two players', () => {
    // The audio joined the playlist 6 seconds later than hls.js did.
    expect(resolveLiveAudioOffset(hls(PDT), 1, audio(PDT + 6000))).toBe(-6)
  })

  it('is unknown until both players have loaded a playlist', () => {
    expect(resolveLiveAudioOffset(null, 0, audio(PDT))).toBeNull()
    expect(resolveLiveAudioOffset(hls(PDT), 0, audio())).toBeNull()
    expect(resolveLiveAudioOffset(hls(PDT), 0, document.createElement('audio'))).toBeNull()
  })

  it('[AC 6.6] is unsupported without dates', () => {
    expect(resolveLiveAudioOffset(hls(null), 0, audio(PDT))).toBe('unsupported')
  })
})

describe('[AC 9.4] describeLiveTimeline', () => {
  const ranges = (...pairs: [number, number][]) =>
    ({
      length: pairs.length,
      start: (i: number) => pairs[i][0],
      end: (i: number) => pairs[i][1],
    }) as unknown as TimeRanges

  it('tells where each element counts its time from and how far it has loaded', () => {
    const hls = {
      latestLevelDetails: {
        fragments: [
          { sn: 355, start: 710.71, duration: 2.002, programDateTime: PDT + 710_710 },
          { sn: 356, start: 712.712, duration: 2.002, programDateTime: PDT + 712_712 },
        ],
      },
    }
    const video = {
      currentTime: 713.3,
      buffered: ranges([700, 716.7]),
    } as unknown as HTMLVideoElement
    const audio = {
      currentTime: 713.6,
      buffered: ranges([0, 1], [700, 716]),
      seekable: ranges([0, 716]),
      getStartDate: () => new Date(PDT - 186),
    } as unknown as HTMLAudioElement

    expect(describeLiveTimeline(hls, video, audio)).toBe(
      `v起点${new Date(PDT).toISOString().slice(11, 23)} a起点${new Date(PDT - 186).toISOString().slice(11, 23)} v713.300/716.700 a713.600/716.000 v断片356@712.712 a範囲0.000-716.000`,
    )
  })

  it('marks what is not known yet', () => {
    const none = ranges()
    const video = { currentTime: 0, buffered: none } as unknown as HTMLVideoElement
    const audio = { currentTime: 0, buffered: none, seekable: none } as unknown as HTMLAudioElement

    expect(describeLiveTimeline(null, video, audio)).toBe(
      'v起点? a起点? v0.000/? a0.000/? v断片? a範囲?',
    )
  })
})

describe('[AC 6.5] the audio start date Safari rounds to the second', () => {
  const hls = {
    latestLevelDetails: { fragments: [{ start: 0, duration: 2.002, programDateTime: PDT + 575 }] },
  }
  const audio = (startDate: number) =>
    ({ getStartDate: () => new Date(startDate) }) as unknown as HTMLAudioElement

  it('reads the dates of an audio playlist', () => {
    const playlist = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:2',
      '#EXTINF:2.005333,',
      `#EXT-X-PROGRAM-DATE-TIME:${new Date(PDT + 575).toISOString()}`,
      'stream0-audio-000000000.ts',
      '#EXTINF:1.984000,',
      '#EXT-X-PROGRAM-DATE-TIME:2023-11-14T22:13:22.580+0000',
      'stream0-audio-000000001.ts',
    ].join('\n')

    expect(parsePlaylistDates(playlist)).toEqual([
      PDT + 575,
      Date.parse('2023-11-14T22:13:22.580Z'),
    ])
  })

  it('reads the zone as ffmpeg writes it', () => {
    const playlist =
      '#EXT-X-PROGRAM-DATE-TIME:2027-01-02T09:31:00.186+0900\n#EXT-X-PROGRAM-DATE-TIME:x\n'

    expect(parsePlaylistDates(playlist)).toEqual([Date.parse('2027-01-02T00:31:00.186Z')])
  })

  it('moves a date on the second to the date of the audio fragment within half a second', () => {
    const dates = [PDT - 1430, PDT + 575, PDT + 2580]

    expect(resolveLiveAudioOffset(hls, 1, audio(PDT + 1000), dates)).toBe(0)
  })

  it('keeps a date that is not on the second', () => {
    expect(resolveLiveAudioOffset(hls, 1, audio(PDT + 575), [PDT + 2580])).toBe(0)
  })

  it('does not know the offset of a date on the second before the audio playlist is read', () => {
    expect(resolveLiveAudioOffset(hls, 1, audio(PDT + 1000), null)).toBeNull()
  })

  it('keeps the date on the second when no audio fragment is within half a second', () => {
    expect(resolveLiveAudioOffset(hls, 1, audio(PDT + 1000), [PDT + 2580])).toBeCloseTo(-0.425, 9)
  })
})

describe('[AC 6.5] LiveAudioSegmentDates', () => {
  const line = (date: number) => `#EXT-X-PROGRAM-DATE-TIME:${new Date(date).toISOString()}\nx.ts\n`
  const audio = (startDate: number) =>
    ({ getStartDate: () => new Date(startDate) }) as unknown as HTMLAudioElement
  const flush = async () => {
    for (let i = 0; i < 5; i++) {
      await Promise.resolve()
    }
  }

  it('reads the audio playlist once and gives its dates', async () => {
    const fetcher = vi.fn(async () => new Response(line(PDT + 575) + line(PDT + 2580)))
    const dates = new LiveAudioSegmentDates('./streamfiles/stream0-audio.m3u8', fetcher)
    expect(dates.read(audio(PDT + 1000))).toBeNull()
    await flush()

    expect(dates.read(audio(PDT + 1000))).toEqual([PDT + 575, PDT + 2580])
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher).toHaveBeenCalledWith('./streamfiles/stream0-audio.m3u8')
  })

  it('reads the playlist again, at most every 2 seconds, while it is older than the audio', async () => {
    vi.useFakeTimers()
    const playlists = [line(PDT - 1425), line(PDT - 1425) + line(PDT + 575)]
    const fetcher = vi.fn(async () => new Response(playlists.shift() ?? ''))
    const dates = new LiveAudioSegmentDates('./a.m3u8', fetcher)
    await flush()
    dates.read(audio(PDT + 1000))
    await flush()
    expect(fetcher).toHaveBeenCalledOnce()

    vi.advanceTimersByTime(2000)
    dates.read(audio(PDT + 1000))
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(dates.read(audio(PDT + 1000))).toEqual([PDT - 1425, PDT + 575])
    vi.advanceTimersByTime(2000)
    dates.read(audio(PDT + 1000))
    expect(fetcher).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })

  it('gives no dates when the playlist cannot be read, so the start date is kept', async () => {
    const dates = new LiveAudioSegmentDates(
      './a.m3u8',
      vi.fn(async () => Promise.reject(new Error('x'))),
    )
    await flush()

    expect(dates.read(audio(PDT + 1000))).toEqual([])
  })
})
