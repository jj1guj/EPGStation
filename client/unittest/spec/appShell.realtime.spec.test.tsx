import { act, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from '@/App'
import {
  SyntheticRealtimeConnection,
  createSuccessfulApiRepository,
  installDashboardFetchMock,
} from './support/appShellSpecSupport'

describe('Requirement 6.1-6.16 version, connection, and scroll history contracts', () => {
  beforeEach(() => {
    localStorage.clear()
    window.history.replaceState(null, '', '/#/')
    installDashboardFetchMock()
  })

  afterEach(() => {
    window.history.replaceState(null, '', '/#/')
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
  it('[AC 6.13] shows Socket.IO initialization failure as a shell snackbar', async () => {
    const apiRepository = createSuccessfulApiRepository(['5.0.0'])

    render(
      <App
        apiRepository={apiRepository}
        realtimeConnectionFactory={() => null}
        osPrefersDark={false}
        viewportWidth={1440}
        initialDrawerState="none"
      />,
    )

    await screen.findByRole('alert')
    expect(screen.getByRole('alert')).toHaveTextContent('SocketIO の初期設定に失敗しました')
  })

  it('[AC 6.13] creates the production realtime connection only after config provides the socket port', async () => {
    const apiRepository = createSuccessfulApiRepository(['5.1.0'])
    const connection = new SyntheticRealtimeConnection()
    const realtimeConnectionConnector = vi.fn(() => connection)

    render(
      <App
        apiRepository={apiRepository}
        realtimeConnectionConnector={realtimeConnectionConnector}
        osPrefersDark={false}
        viewportWidth={1440}
        initialDrawerState="none"
      />,
    )

    expect(realtimeConnectionConnector).not.toHaveBeenCalled()

    await waitFor(() => {
      expect(realtimeConnectionConnector).toHaveBeenCalledWith({
        socketIOPort: 1234,
      })
    })
  })

  it('[AC 6.13] shows Socket.IO initialization failure when the production connector cannot create a socket', async () => {
    const apiRepository = createSuccessfulApiRepository(['5.2.0'])

    render(
      <App
        apiRepository={apiRepository}
        realtimeConnectionConnector={() => null}
        osPrefersDark={false}
        viewportWidth={1440}
        initialDrawerState="none"
      />,
    )

    await screen.findByRole('alert')
    expect(screen.getByRole('alert')).toHaveTextContent('SocketIO の初期設定に失敗しました')
  })

  const renderConnected = async (route = '/#/recorded?keyword=synthetic', isStrict = false) => {
    vi.useFakeTimers()
    window.history.replaceState(null, '', route)
    const connection = new SyntheticRealtimeConnection()
    const app = (
      <App
        apiRepository={createSuccessfulApiRepository(['3.0.0'])}
        realtimeConnectionFactory={() => connection}
        osPrefersDark={false}
        viewportWidth={1440}
        initialDrawerState="none"
      />
    )
    const view = render(isStrict ? <StrictMode>{app}</StrictMode> : app)
    const pass = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
      })
    const emit = (name: 'connect' | 'disconnect') => {
      act(() => {
        connection.emit(name)
      })
    }
    await pass(100)

    return { ...view, emit, pass }
  }

  it('[AC 6.4] [AC 6.5] [AC 6.9] keeps the screen usable, in place and quiet through a short interruption', async () => {
    const { emit, pass } = await renderConnected()
    const main = screen.getByTestId('shell-main')
    const content = main.firstElementChild
    const hash = window.location.hash

    emit('disconnect')
    await pass(9900)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    emit('connect')
    expect(window.location.hash).toBe(hash)
    await pass(12_000)
    expect(window.location.hash).toBe(hash)
    expect(main.firstElementChild).toBe(content)
    expect(screen.queryByText('接続が切断されました')).not.toBeInTheDocument()
    expect(screen.queryByText('再接続されました')).not.toBeInTheDocument()
  })

  it.each([false, true])(
    '[AC 6.6] [AC 6.9] [AC 6.11] reports a long interruption and its end (StrictMode: %s)',
    async (isStrict) => {
      const { emit, pass } = await renderConnected(undefined, isStrict)

      emit('disconnect')
      await pass(10_100)
      expect(screen.getByRole('alert')).toHaveTextContent('接続が切断されました')
      await pass(1500)
      expect(screen.queryByText('接続が切断されました')).not.toBeInTheDocument()

      emit('connect')
      expect(screen.getByRole('alert')).toHaveTextContent('再接続されました')
      expect(window.location.hash).toContain('keyword=synthetic')
    },
  )

  it('[AC 6.24] keeps the reconnect snackbar for its full time when the disconnect snackbar is still counting down', async () => {
    const { emit, pass } = await renderConnected()

    emit('disconnect')
    await pass(11_000)
    expect(screen.getByRole('alert')).toHaveTextContent('接続が切断されました')
    emit('connect')
    await pass(1200)
    expect(screen.getByRole('alert')).toHaveTextContent('再接続されました')
    await pass(400)
    expect(screen.queryByText('再接続されました')).not.toBeInTheDocument()
  })

  it('[AC 6.9] waits again when the page becomes visible', async () => {
    const { emit, pass } = await renderConnected()

    emit('disconnect')
    await pass(9000)
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await pass(9000)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await pass(1100)
    expect(screen.getByRole('alert')).toHaveTextContent('接続が切断されました')
  })

  it('[AC 6.10] ignores a connect event without a prior disconnect', async () => {
    const { emit, pass } = await renderConnected()

    emit('connect')
    await pass(100)
    expect(screen.queryByText('再接続されました')).not.toBeInTheDocument()
    expect(window.location.hash).toContain('keyword=synthetic')
  })

  it('[AC 6.9] cancels the pending notice when the shell unmounts', async () => {
    const { emit, unmount } = await renderConnected()

    emit('disconnect')
    const pendingTimerCount = vi.getTimerCount()
    unmount()
    expect(vi.getTimerCount()).toBeLessThan(pendingTimerCount)
  })

  it('[AC 6.13] shows Socket.IO initialization failure when the connection factory throws synchronously', async () => {
    const apiRepository = createSuccessfulApiRepository(['5.3.0'])

    render(
      <App
        apiRepository={apiRepository}
        realtimeConnectionFactory={() => {
          throw new Error('synthetic factory failure')
        }}
        osPrefersDark={false}
        viewportWidth={1440}
        initialDrawerState="none"
      />,
    )

    await screen.findByRole('alert')
    expect(screen.getByRole('alert')).toHaveTextContent('SocketIO の初期設定に失敗しました')
  })

  it('[AC 6.13] does not show a stale initialization failure snackbar after the shell unmounts first', async () => {
    vi.useFakeTimers()
    const apiRepository = createSuccessfulApiRepository(['5.4.0'])

    const { unmount } = render(
      <App
        apiRepository={apiRepository}
        realtimeConnectionFactory={() => null}
        osPrefersDark={false}
        viewportWidth={1440}
        initialDrawerState="none"
      />,
    )

    unmount()

    await act(async () => {
      await vi.runOnlyPendingTimersAsync()
    })
  })
})
