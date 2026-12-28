import { useMemo, useSyncExternalStore, type ReactNode } from 'react'
import {
  readPlaybackPositionsSnapshot,
  readWatchedRatio,
  subscribePlaybackPositions,
} from '@/features/video/playback/recordedPlaybackPositions'
import type { RecordedListItem } from '../recordedApi'
import styles from './RecordedWatchProgress.module.css'

const MIN_VISIBLE_PERCENT = 2

/** Draws how far a recording was watched over its thumbnail (requirements.md 1 の 5). */
export function RecordedWatchProgress({
  item,
  className,
  children,
}: {
  item: Pick<RecordedListItem, 'id' | 'startAt' | 'endAt'>
  /** Takes over the layout of the thumbnail. */
  className: string
  children: ReactNode
}) {
  const snapshot = useSyncExternalStore(subscribePlaybackPositions, readPlaybackPositionsSnapshot)
  const { id, startAt, endAt } = item
  const ratio = useMemo(
    () =>
      id === undefined
        ? null
        : readWatchedRatio(
            snapshot,
            id,
            startAt === undefined || endAt === undefined ? 0 : (endAt - startAt) / 1000,
          ),
    [endAt, id, snapshot, startAt],
  )
  if (ratio === null) {
    return children
  }
  const percent = ratio * 100

  return (
    <span className={`${className} ${styles.frame}`}>
      {children}
      <span
        aria-label="視聴済み"
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={Math.floor(percent)}
        className={styles.track}
        role="progressbar"
      >
        <span
          className={styles.bar}
          style={{ width: `${Math.max(MIN_VISIBLE_PERCENT, percent)}%` }}
        />
      </span>
    </span>
  )
}
