import { describe, expect, it } from 'vitest'
import {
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
