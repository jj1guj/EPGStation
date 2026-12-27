import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '@/App'
import type { RecordedApiRepository } from '@/features/recorded/recordedApi'
import { DefaultSettingsFactory } from '@/shared/settings/defaultSettings'
import { expectHashRoute } from '../hashRouteAssertions'
import { createShellRepository } from './recordedSpecHelpers'
import { createRecordedRepository } from './recordedSpecRepository'

function renderApp(recordedApiRepository: RecordedApiRepository, viewportWidth = 1440) {
  return render(
    <App
      settings={new DefaultSettingsFactory().create()}
      apiRepository={createShellRepository()}
      recordedApiRepository={recordedApiRepository}
      osPrefersDark={false}
      viewportWidth={viewportWidth}
      initialDrawerState="none"
    />,
  )
}

describe('Recorded playlists', () => {
  beforeEach(() => {
    localStorage.clear()
    window.history.replaceState(null, '', '/#/recorded/playlists')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('[AC 6.1] opens the playlists from the recorded list title bar', async () => {
    window.history.replaceState(null, '', '/#/recorded')
    renderApp(createRecordedRepository())

    await screen.findByTestId('recorded-page')
    fireEvent.click(screen.getByRole('button', { name: '再生リスト' }))

    await screen.findByTestId('recorded-playlists-page')
    expectHashRoute('#/recorded/playlists')
  })

  it('[AC 6.2] [AC 6.3] [AC 6.4] lists the directories in API order as links to the oldest-first list', async () => {
    renderApp(createRecordedRepository())

    const links = await screen.findAllByTestId('recorded-playlist-item')
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('再生リスト')
    expect(links).toHaveLength(2)
    expect(links[0]).toHaveTextContent('落語・園芸')
    expect(links[0]).toHaveTextContent('28件')
    expect(links[0]).toHaveTextContent('最新: 2026/12/27')
    expect(within(links[0]).getByTestId('recorded-thumbnail')).toHaveAttribute(
      'src',
      './api/thumbnails/301',
    )
    expect(links[1]).toHaveTextContent('anime/a & b')
    expect(within(links[1]).getByTestId('recorded-no-image')).toBeInTheDocument()

    fireEvent.error(within(links[0]).getByTestId('recorded-thumbnail'))
    expect(within(links[0]).getByTestId('recorded-no-image')).toBeInTheDocument()

    fireEvent.click(links[1])
    await screen.findByTestId('recorded-page')
    const query = new URLSearchParams(window.location.hash.split('?')[1])
    expect(query.get('directory')).toBe('anime/a & b')
    expect(query.get('isReverse')).toBe('true')
  })

  it('[AC 6.5] says that no recording is saved in a sub directory', async () => {
    const repository = createRecordedRepository()
    vi.mocked(repository.fetchRecordedDirectories).mockResolvedValue({ ok: true, value: [] })
    renderApp(repository)

    expect(
      await screen.findByText('サブディレクトリに保存された録画はありません'),
    ).toBeInTheDocument()
  })

  it('[AC 6.6] reports a fetch failure in the page and the snackbar', async () => {
    const repository = createRecordedRepository()
    vi.mocked(repository.fetchRecordedDirectories).mockResolvedValue({
      ok: false,
      error: 'recorded-directories-failed',
      message: '再生リストの取得に失敗',
    })
    renderApp(repository)

    expect(await screen.findByTestId('recorded-playlists-error')).toHaveTextContent(
      '再生リストの取得に失敗',
    )
    await waitFor(() => expect(screen.getAllByText('再生リストの取得に失敗')).toHaveLength(2))
  })

  it('shows the loading text only while a slow fetch is pending', async () => {
    vi.useFakeTimers()
    const repository = createRecordedRepository()
    vi.mocked(repository.fetchRecordedDirectories).mockReturnValue(new Promise(() => undefined))
    renderApp(repository)

    expect(screen.queryByTestId('recorded-playlists-loading')).not.toBeInTheDocument()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    expect(screen.getByTestId('recorded-playlists-loading')).toHaveTextContent('読み込み中')
  })

  it.each([
    [1440, 'large-card'],
    [390, 'small-card'],
  ])('[AC 6.8] uses the card layout for a %d px wide screen: %s', async (width, layout) => {
    renderApp(createRecordedRepository(), width)

    expect(await screen.findByTestId('recorded-playlists-page')).toHaveAttribute(
      'data-recorded-layout',
      layout,
    )
  })
})

describe('Recorded list of one playlist', () => {
  beforeEach(() => {
    localStorage.clear()
    window.history.replaceState(
      null,
      '',
      `/#/recorded?directory=${encodeURIComponent('落語・園芸')}&isReverse=true&page=2`,
    )
  })

  it('[AC 1.17] [AC 1.18] shows the directory as the title and switches the order from page 1', async () => {
    const repository = createRecordedRepository()
    renderApp(repository)

    await screen.findByTestId('recorded-page')
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('落語・園芸')
    expect(repository.fetchRecorded).toHaveBeenLastCalledWith(
      expect.objectContaining({ directory: '落語・園芸', isReverse: true, page: 2 }),
    )

    fireEvent.click(screen.getByRole('button', { name: '新しい順に並べ替え' }))
    await waitFor(() =>
      expect(repository.fetchRecorded).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ isReverse: true }),
      ),
    )
    expect(repository.fetchRecorded).toHaveBeenLastCalledWith(
      expect.objectContaining({ directory: '落語・園芸', page: 1 }),
    )

    fireEvent.click(await screen.findByRole('button', { name: '古い順に並べ替え' }))
    await waitFor(() =>
      expect(repository.fetchRecorded).toHaveBeenLastCalledWith(
        expect.objectContaining({ directory: '落語・園芸', isReverse: true, page: 1 }),
      ),
    )
  })

  it('[AC 1.19] searches all recordings from a playlist', async () => {
    renderApp(createRecordedRepository())

    await screen.findByTestId('recorded-page')
    fireEvent.click(screen.getByRole('button', { name: '録画検索' }))
    fireEvent.change(await screen.findByRole('textbox', { name: 'キーワード' }), {
      target: { value: 'alpha' },
    })
    fireEvent.click(screen.getAllByRole('button', { name: '検索' }).at(-1)!)

    await waitFor(() => expectHashRoute('#/recorded?keyword=alpha'))
  })

  it('[AC 1.18] has no order button outside a playlist', async () => {
    window.history.replaceState(null, '', '/#/recorded')
    renderApp(createRecordedRepository())

    await screen.findByTestId('recorded-page')
    expect(screen.queryByRole('button', { name: /順に並べ替え/ })).not.toBeInTheDocument()
  })
})
