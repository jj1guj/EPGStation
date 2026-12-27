import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { LiveStreamSelectDialog } from '@/features/onair/LiveStreamSelectDialog'
import {
  normalizeOnAirSelectStreamSetting,
  readOnAirSelectStreamSetting,
  writeOnAirSelectStreamSetting,
} from '@/features/onair/onairRequests'
import {
  normalizeRecordedSelectStreamSetting,
  readRecordedSelectStreamSetting,
  writeRecordedSelectStreamSetting,
} from '@/features/recorded/recordedRequests'
import { DefaultSettingsFactory } from '@/shared/settings'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15'

function stubNavigator(userAgent: string, platform: string, maxTouchPoints: number) {
  vi.stubGlobal('navigator', { userAgent, platform, maxTouchPoints })
}

describe('default stream type on iPhone and iPad', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it.each([
    ['iPhone', IPHONE, 'iPhone', 5],
    ['iPad with a desktop user agent', MAC, 'MacIntel', 5],
  ])('[AC 9.7, 9.8] is HLS on %s', (_name, userAgent, platform, touchPoints) => {
    stubNavigator(userAgent, platform, touchPoints)
    expect(readOnAirSelectStreamSetting(localStorage)).toEqual({
      useURLScheme: false,
      type: 'HLS',
      mode: 0,
    })
    expect(readRecordedSelectStreamSetting(localStorage)).toEqual({ type: 'HLS', mode: 0 })
  })

  it.each([
    ['Mac', MAC, 'MacIntel', 0],
    ['Android', 'Mozilla/5.0 (Linux; Android 16; Pixel 9)', 'Linux armv8l', 5],
  ])('[AC 9.7, 9.8] is unchanged on %s', (_name, userAgent, platform, touchPoints) => {
    stubNavigator(userAgent, platform, touchPoints)
    expect(readOnAirSelectStreamSetting(localStorage).type).toBe('M2TS')
    expect(readRecordedSelectStreamSetting(localStorage).type).toBe('WebM')
  })

  it('keeps the type the user chose before', () => {
    stubNavigator(IPHONE, 'iPhone', 5)
    writeOnAirSelectStreamSetting(localStorage, { useURLScheme: false, type: 'M2TS-LL', mode: 1 })
    writeRecordedSelectStreamSetting(localStorage, { type: 'MP4', mode: 1 })
    expect(readOnAirSelectStreamSetting(localStorage)).toMatchObject({ type: 'M2TS-LL', mode: 1 })
    expect(readRecordedSelectStreamSetting(localStorage)).toEqual({ type: 'MP4', mode: 1 })
  })

  it('falls back to the first candidate when the server offers no HLS', () => {
    stubNavigator(IPHONE, 'iPhone', 5)
    expect(
      normalizeOnAirSelectStreamSetting({
        saved: readOnAirSelectStreamSetting(localStorage),
        candidates: [{ type: 'M2TS-LL', modes: ['1080p'] }],
      }).type,
    ).toBe('M2TS-LL')
    expect(
      normalizeRecordedSelectStreamSetting({
        saved: readRecordedSelectStreamSetting(localStorage),
        candidates: [{ type: 'MP4', modes: ['720p'] }],
      }).type,
    ).toBe('MP4')
  })

  it('[On Air AC 14] returns to HLS when the external app switch is turned off', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE)
    render(
      <MemoryRouter>
        <LiveStreamSelectDialog
          open
          channel={{ id: 1, name: 'ch' }}
          settings={new DefaultSettingsFactory().create()}
          streamConfig={{
            live: {
              ts: {
                m2ts: [{ name: '1080p' }],
                m2tsll: ['1080p'],
                hls: ['1080p'],
              },
            },
          }}
          onClose={vi.fn()}
          onSnackbar={vi.fn()}
        />
      </MemoryRouter>,
    )
    const toggle = screen.getByRole('switch', { name: '外部アプリで開く' })
    expect(screen.getByLabelText('配信方式')).toHaveTextContent('HLS')
    fireEvent.click(toggle)
    expect(screen.getByLabelText('配信方式')).toHaveTextContent('M2TS')
    fireEvent.click(toggle)
    expect(screen.getByLabelText('配信方式')).toHaveTextContent('HLS')
  })
})
