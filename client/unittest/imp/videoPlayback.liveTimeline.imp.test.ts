import { describe, expect, it } from 'vitest'
import {
  describeLiveTimeline,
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
