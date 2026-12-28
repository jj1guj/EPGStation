import type { QueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import type { ShellSnackbarState } from '../AppShell'
import { hasSocketIOPort, type ActiveServerConfig } from '../lib/serverConfigSelectors'
import {
  DISCONNECT_MESSAGE,
  RECONNECT_MESSAGE,
  SOCKET_INITIALIZATION_FAILURE_MESSAGE,
  type RealtimeConnection,
  type RealtimeConnectionConfig,
  type RealtimeConnectionConnector,
  type RealtimeConnectionFactory,
} from '../realtime'
import {
  REALTIME_RECONNECT_QUERY_KEYS,
  REALTIME_UPDATE_ENCODE_QUERY_KEYS,
  REALTIME_UPDATE_STATUS_QUERY_KEYS,
  invalidateRealtimeQueries,
} from '../realtimeInvalidation'

/** Shorter interruptions are normal on a phone and need no attention. */
const DISCONNECT_NOTICE_DELAY_MS = 10_000

export interface RealtimeConnectionInput {
  realtimeConnectionFactory: RealtimeConnectionFactory | undefined
  realtimeConnectionConnector: RealtimeConnectionConnector | undefined
  activeServerConfig: ActiveServerConfig
  queryClient: QueryClient
  showSnackbar: (snackbar: ShellSnackbarState) => void
  refreshVersion: (options: { notifyOnFailure: boolean }) => Promise<void>
}

export function useRealtimeConnection({
  realtimeConnectionFactory,
  realtimeConnectionConnector,
  activeServerConfig,
  queryClient,
  showSnackbar,
  refreshVersion,
}: RealtimeConnectionInput): void {
  useEffect(() => {
    const resolveRealtimeConnectionFactory = (): RealtimeConnectionFactory | undefined => {
      if (realtimeConnectionFactory !== undefined) {
        return realtimeConnectionFactory
      }

      if (realtimeConnectionConnector === undefined || !hasSocketIOPort(activeServerConfig)) {
        return undefined
      }

      const connectionConfig: RealtimeConnectionConfig = {
        socketIOPort: activeServerConfig.socketIOPort,
      }

      return () => realtimeConnectionConnector(connectionConfig)
    }
    const createRealtimeConnection = resolveRealtimeConnectionFactory()

    if (createRealtimeConnection === undefined) {
      return () => undefined
    }

    let connection: RealtimeConnection | null = null

    // Both cleanups below call clearTimeout on this exact timer before the effect can be torn
    // down again, so by the time either callback could run, it is guaranteed still mounted with
    // this effect active: there is no cancelled-but-still-firing case to guard against here.
    try {
      connection = createRealtimeConnection()
    } catch {
      const snackbarTimer = setTimeout(() => {
        showSnackbar({
          text: SOCKET_INITIALIZATION_FAILURE_MESSAGE,
          severity: 'error',
        })
      }, 0)

      return () => {
        clearTimeout(snackbarTimer)
      }
    }

    if (connection === null) {
      const snackbarTimer = setTimeout(() => {
        showSnackbar({
          text: SOCKET_INITIALIZATION_FAILURE_MESSAGE,
          severity: 'error',
        })
      }, 0)

      return () => {
        clearTimeout(snackbarTimer)
      }
    }

    let isDisconnected = false
    let isNotified = false
    let noticeTimer: ReturnType<typeof setTimeout> | undefined

    const scheduleNotice = () => {
      clearTimeout(noticeTimer)
      noticeTimer = setTimeout(() => {
        isNotified = true
        showSnackbar({
          text: DISCONNECT_MESSAGE,
          severity: 'error',
        })
      }, DISCONNECT_NOTICE_DELAY_MS)
    }
    const handleDisconnect = () => {
      isDisconnected = true
      scheduleNotice()
    }
    const handleConnect = () => {
      if (!isDisconnected) {
        return
      }
      isDisconnected = false
      clearTimeout(noticeTimer)
      // The route stays as it is: leaving it would stop the video that is being watched.
      invalidateRealtimeQueries({
        queryClient,
        queryKeys: REALTIME_RECONNECT_QUERY_KEYS,
      })
      if (isNotified) {
        isNotified = false
        showSnackbar({
          text: RECONNECT_MESSAGE,
        })
      }
    }
    const handleVisibilityChange = () => {
      // A suspended page wakes up with the time already over, before it could reconnect.
      if (!document.hidden && isDisconnected && !isNotified) {
        scheduleNotice()
      }
    }
    const handleUpdateStatus = () => {
      // version の取得完了を待ってから invalidate すると、応答が返らない要求が 1 つあるだけで
      // 以後の updateStatus がすべてその地点で止まり、画面の更新が無言で行われなくなる。
      // 両方を行う点は変わらないが、待ち合わせはしない。
      invalidateRealtimeQueries({
        queryClient,
        queryKeys: REALTIME_UPDATE_STATUS_QUERY_KEYS,
      })
      void refreshVersion({
        notifyOnFailure: false,
      })
    }
    const handleUpdateEncode = () => {
      invalidateRealtimeQueries({
        queryClient,
        queryKeys: REALTIME_UPDATE_ENCODE_QUERY_KEYS,
      })
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    connection.on('disconnect', handleDisconnect)
    connection.on('connect', handleConnect)
    connection.on('updateStatus', handleUpdateStatus)
    connection.on('updateEncode', handleUpdateEncode)

    return () => {
      clearTimeout(noticeTimer)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      connection?.off('disconnect', handleDisconnect)
      connection?.off('connect', handleConnect)
      connection?.off('updateStatus', handleUpdateStatus)
      connection?.off('updateEncode', handleUpdateEncode)
      connection?.disconnect?.()
    }
  }, [
    activeServerConfig,
    queryClient,
    realtimeConnectionConnector,
    realtimeConnectionFactory,
    refreshVersion,
    showSnackbar,
  ])
}
