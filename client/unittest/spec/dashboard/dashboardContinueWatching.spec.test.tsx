import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '@/App'
import { savePlaybackPosition } from '@/features/video/playback/recordedPlaybackPositions'
import { DefaultSettingsFactory } from '@/shared/settings/defaultSettings'
import {
  createDashboardRepository,
  createRecordedRepository,
  createShellRepository,
} from './dashboardTestKit'

const TEST_ID = 'dashboard-continue-watching'

function save(overrides: Partial<Parameters<typeof savePlaybackPosition>[0]> = {}) {
  savePlaybackPosition({
    videoFileId: 201,
    recordedId: 101,
    path: '/recorded/watch?videoId=201&recordedId=101',
    position: 754,
    duration: 1770,
    isInProgressRecording: false,
    ...overrides,
  })
}

async function renderDashboard(videoFileIds: number[] | null = [201]) {
  const recorded = createRecordedRepository()
  const fetchDetail = vi.fn(async () =>
    videoFileIds === null
      ? { ok: false as const, error: 'recorded-fetch-failed' as const, message: 'failed' }
      : {
          ok: true as const,
          value: {
            id: 101,
            name: 'Synthetic half-watched',
            videoFiles: videoFileIds.map((id) => ({ id })),
          },
        },
  )
  Object.assign(recorded, { fetchRecordedDetail: fetchDetail })
  render(
    <App
      settings={new DefaultSettingsFactory().create()}
      apiRepository={createShellRepository()}
      dashboardApiRepository={createDashboardRepository()}
      recordedApiRepository={recorded}
      osPrefersDark={false}
      initialDrawerState="none"
    />,
  )
  await screen.findByTestId('dashboard-page')
  return fetchDetail
}

describe('[AC 1.11] continue watching on the dashboard', () => {
  beforeEach(() => {
    localStorage.clear()
    window.history.replaceState(null, '', '/#/')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('opens the recording watched last', async () => {
    save({ videoFileId: 300, recordedId: 300 })
    save()
    await renderDashboard()
    const card = await screen.findByTestId(TEST_ID)
    expect(card).toHaveTextContent('続きを見る 12:34 / 29:30')
    fireEvent.click(screen.getByRole('button', { name: /Synthetic half-watched/ }))
    await waitFor(() => {
      expect(window.location.hash).toContain('/recorded/watch?videoId=201&recordedId=101')
    })
  })

  it('shows only the position while the length is unknown', async () => {
    save({ duration: 0 })
    await renderDashboard()
    expect(await screen.findByTestId(TEST_ID)).not.toHaveTextContent('/')
  })

  it('goes away when it is closed, and returns when the recording is played again', async () => {
    save()
    await renderDashboard()
    await screen.findByTestId(TEST_ID)
    fireEvent.click(screen.getByRole('button', { name: '続きを見るを閉じる' }))
    expect(screen.queryByTestId(TEST_ID)).toBeNull()
    act(() => {
      save({ position: 800 })
    })
    expect(await screen.findByTestId(TEST_ID)).toHaveTextContent('13:20')
  })

  it.each([
    ['the recording is gone', null],
    ['the video file is gone', [999]],
  ])('shows nothing when %s', async (_name, videoFileIds) => {
    save()
    const fetchDetail = await renderDashboard(videoFileIds)
    await waitFor(() => {
      expect(fetchDetail).toHaveBeenCalled()
    })
    await act(async () => undefined)
    expect(screen.queryByTestId(TEST_ID)).toBeNull()
  })

  it('asks for nothing when there is nothing to continue', async () => {
    const fetchDetail = await renderDashboard()
    save({ recordedId: null })
    await act(async () => undefined)
    expect(fetchDetail).not.toHaveBeenCalled()
    expect(screen.queryByTestId(TEST_ID)).toBeNull()
  })
})
