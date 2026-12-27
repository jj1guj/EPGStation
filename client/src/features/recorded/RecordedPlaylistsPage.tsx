import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { Link } from 'react-router-dom'

import { SHELL_NAVIGATION_DRAWER_ID } from '@/app/AppShell'
import { useScrollHistoryPageReady } from '@/app/scrollHistory'
import { TitleBar } from '@/app/titleBar'
import { useDeferredLoading } from '@/shared/useDeferredLoading'
import { useMeasuredContainerWidth } from '@/shared/useMeasuredContainerWidth'
import styles from './RecordedPage.module.css'
import { RecordedThumbnail } from './components/RecordedListItemView'
import { formatRecordedDate, resolveRecordedLayout } from './lib/recordedFormat'
import type { RecordedPageProps } from './recordedPageProps'
import type { RecordedDirectoryItem } from './recordedApi'
import { RECORDED_DIRECTORIES_QUERY_KEY, buildRecordedDirectoryPath } from './recordedRequests'

function PlaylistCard({ item, isLarge }: { item: RecordedDirectoryItem; isLarge: boolean }) {
  const texts = (
    <>
      <h2 className={styles.itemTitle}>{item.directory}</h2>
      <div className={styles.itemMeta}>{item.count}件</div>
      <div className={styles.itemMeta}>最新: {formatRecordedDate(item.latestStartAt)}</div>
    </>
  )

  return (
    <Link
      className={`${styles.card} ${styles.playlistCard}`}
      data-testid="recorded-playlist-item"
      to={buildRecordedDirectoryPath(item.directory)}
    >
      <RecordedThumbnail
        // A new thumbnail has to be tried again even if the previous one failed to load.
        key={item.thumbnailId}
        item={{ thumbnails: item.thumbnailId === undefined ? [] : [item.thumbnailId] }}
        label={item.directory}
      />
      {isLarge ? <div className={styles.cardBody}>{texts}</div> : texts}
    </Link>
  )
}

/** The directories recordings are saved in, each opened as a list in broadcast order. */
export function RecordedPlaylistsPage({
  isNavigationOpen,
  onNavigationClick,
  settings,
  viewportWidth,
  containerWidth,
  apiRepository,
  onFetchFailure,
}: RecordedPageProps) {
  const [pageContainerRef, measuredContainerWidth] = useMeasuredContainerWidth<HTMLElement>()
  const { data, isFetching } = useQuery({
    queryKey: RECORDED_DIRECTORIES_QUERY_KEY,
    queryFn: () => apiRepository.fetchRecordedDirectories(),
  })
  const showLoadingIndicator = useDeferredLoading(data === undefined)
  useScrollHistoryPageReady(data !== undefined && !isFetching, '/recorded/playlists')
  const failureMessage = data?.ok === false ? data.message : undefined

  useEffect(() => {
    if (failureMessage !== undefined) {
      onFetchFailure({ text: failureMessage, severity: 'error' })
    }
  }, [failureMessage, onFetchFailure])

  // The table has no column for these items, so the cards are used even in the table mode.
  const layout = resolveRecordedLayout(containerWidth ?? measuredContainerWidth ?? viewportWidth, {
    ...settings,
    isShowTableMode: false,
  })

  return (
    <>
      <TitleBar
        title="再生リスト"
        isNavigationOpen={isNavigationOpen}
        navigationControlsId={SHELL_NAVIGATION_DRAWER_ID}
        onNavigationClick={onNavigationClick}
      />
      <section
        ref={pageContainerRef}
        className={styles.recordedPage}
        data-recorded-layout={layout}
        data-testid="recorded-playlists-page"
        aria-label="再生リスト一覧"
      >
        {showLoadingIndicator ? (
          <div
            className={styles.state}
            data-testid="recorded-playlists-loading"
            role="status"
            aria-live="polite"
          >
            読み込み中
          </div>
        ) : data === undefined ? undefined : !data.ok ? (
          <div className={styles.state} data-testid="recorded-playlists-error">
            {data.message}
          </div>
        ) : data.value.length === 0 ? (
          <div className={styles.state}>サブディレクトリに保存された録画はありません</div>
        ) : (
          <div className={layout === 'large-card' ? styles.cards : styles.smallCards}>
            {data.value.map((item) => (
              <PlaylistCard key={item.directory} item={item} isLarge={layout === 'large-card'} />
            ))}
          </div>
        )}
      </section>
    </>
  )
}
