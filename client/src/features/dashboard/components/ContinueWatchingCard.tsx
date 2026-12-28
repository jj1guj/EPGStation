import { useQuery } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import type { RecordedApiRepository } from '@/features/recorded/recordedApi'
import { formatPlaybackTime } from '@/features/video/playback/playbackControls'
import {
  dismissPlaybackPosition,
  readLatestPlaybackPosition,
  subscribePlaybackPositions,
} from '@/features/video/playback/recordedPlaybackPositions'
import styles from '../DashboardPage.module.css'

/** The recording watched last on this device (requirements.md 1 の 11). */
export function ContinueWatchingCard({
  apiRepository,
  isHalfWidth,
  onOpen,
}: {
  apiRepository: RecordedApiRepository
  isHalfWidth: boolean
  onOpen: (path: string) => void
}) {
  const entry = useSyncExternalStore(subscribePlaybackPositions, readLatestPlaybackPosition)
  const recordedId = entry?.recordedId ?? null
  const query = useQuery({
    queryKey: ['continue-watching', recordedId, isHalfWidth],
    enabled: recordedId !== null,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const result = await apiRepository.fetchRecordedDetail({
        recordedId: recordedId ?? 0,
        isHalfWidth,
      })

      return result.ok ? result.value : null
    },
  })
  const item = query.data ?? null
  if (
    entry === null ||
    item === null ||
    item.videoFiles?.some(({ id }) => id === entry.videoFileId) !== true
  ) {
    return undefined
  }

  return (
    <section
      aria-label="続きを見る"
      className={styles.continueCard}
      data-testid="dashboard-continue-watching"
    >
      <button
        className={styles.continueButton}
        type="button"
        onClick={() => {
          onOpen(entry.path)
        }}
      >
        <span aria-hidden="true" className={styles.continueIcon} />
        <span className={styles.continueText}>
          <span className={styles.itemMeta}>
            続きを見る {formatPlaybackTime(entry.position)}
            {entry.duration > 0 ? ` / ${formatPlaybackTime(entry.duration)}` : ''}
          </span>
          <span className={styles.continueTitle}>{item.name}</span>
        </span>
      </button>
      <button
        aria-label="続きを見るを閉じる"
        className={styles.continueCloseButton}
        type="button"
        onClick={() => {
          dismissPlaybackPosition(entry.videoFileId)
        }}
      >
        <span aria-hidden="true" className={styles.continueCloseIcon} />
      </button>
    </section>
  )
}
