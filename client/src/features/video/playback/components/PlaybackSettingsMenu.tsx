import { useEffect, useRef } from 'react'
import type { PlaybackQualityChoice } from '../playbackQuality'
import styles from '../PlaybackPage.module.css'

/** Which list of the settings menu is open. */
export type PlaybackSettingsView = 'closed' | 'main' | 'quality' | 'audioDelay'

const LIST_LABELS = { quality: '画質', audioDelay: '音の遅れ' } as const

const SETTINGS_BUTTON_ATTRIBUTE = 'data-playback-settings-button'

/** The gear button of the bottom controls (requirements.md 8). */
export function PlaybackSettingsButton({
  view,
  onViewChange,
}: {
  view: PlaybackSettingsView
  onViewChange: (view: PlaybackSettingsView) => void
}) {
  return (
    <button
      aria-expanded={view !== 'closed'}
      aria-haspopup="menu"
      aria-label="設定"
      type="button"
      {...{ [SETTINGS_BUTTON_ATTRIBUTE]: '' }}
      onClick={() => {
        onViewChange(view === 'closed' ? 'main' : 'closed')
      }}
    >
      <span aria-hidden="true" className={styles.playbackIcon} data-playback-icon="settings" />
    </button>
  )
}

/** The settings drawn inside the player, so that they stay visible in fullscreen. */
export function PlaybackSettingsMenu({
  view,
  quality,
  audioDelay,
  onViewChange,
}: {
  view: PlaybackSettingsView
  /** The qualities, offered when there are more than one (requirements.md 8.2). */
  quality?: PlaybackQualityChoice
  /** The delays of the sound output, offered while the audio element plays it (8.7). */
  audioDelay?: PlaybackQualityChoice
  onViewChange: (view: PlaybackSettingsView) => void
}) {
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (view === 'closed') {
      return
    }
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (
        menuRef.current?.contains(target) !== true &&
        target?.closest(`[${SETTINGS_BUTTON_ATTRIBUTE}]`) == null
      ) {
        onViewChange('closed')
      }
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onViewChange('closed')
      }
    }
    document.addEventListener('pointerdown', closeOutside, true)
    document.addEventListener('keydown', closeOnEscape)

    return () => {
      document.removeEventListener('pointerdown', closeOutside, true)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [onViewChange, view])

  if (view === 'closed') {
    return undefined
  }
  const lists = {
    quality: quality !== undefined && quality.names.length > 1 ? quality : undefined,
    audioDelay,
  }
  // Taps on the menu must not reach the player, which shows or hides the controls on them.
  const stop = (event: { stopPropagation: () => void }) => {
    event.stopPropagation()
  }
  const openList = view === 'main' ? undefined : lists[view]

  return (
    <div
      className={styles.settingsMenu}
      data-testid="playback-settings-menu"
      ref={menuRef}
      role="menu"
      aria-label={view === 'main' ? '設定' : LIST_LABELS[view]}
      onPointerDown={stop}
      onPointerMove={stop}
      onPointerUp={stop}
      onClick={stop}
    >
      {view === 'main' || openList === undefined ? (
        (['quality', 'audioDelay'] as const).map((list) => {
          const choice = lists[list]
          return choice === undefined ? undefined : (
            <button
              className={styles.settingsItem}
              key={list}
              role="menuitem"
              type="button"
              onClick={() => {
                onViewChange(list)
              }}
            >
              <span className={styles.settingsLabel}>{LIST_LABELS[list]}</span>
              <span className={styles.settingsValue}>{choice.names[choice.current] ?? ''}</span>
              <span aria-hidden="true" className={styles.playbackIcon} data-playback-icon="next" />
            </button>
          )
        })
      ) : (
        <>
          <button
            className={`${styles.settingsItem} ${styles.settingsHeader}`}
            role="menuitem"
            type="button"
            aria-label="戻る"
            onClick={() => {
              onViewChange('main')
            }}
          >
            <span aria-hidden="true" className={styles.playbackIcon} data-playback-icon="back" />
            <span className={styles.settingsLabel}>
              {LIST_LABELS[view as 'quality' | 'audioDelay']}
            </span>
          </button>
          {openList.names.map((name, index) => (
            <button
              aria-checked={index === openList.current}
              className={styles.settingsItem}
              key={`${index}-${name}`}
              role="menuitemradio"
              type="button"
              onClick={() => {
                onViewChange('closed')
                if (index !== openList.current) {
                  openList.onSelect(index)
                }
              }}
            >
              <span
                aria-hidden="true"
                className={styles.playbackIcon}
                data-playback-icon={index === openList.current ? 'check' : 'none'}
              />
              <span className={styles.settingsLabel}>{name}</span>
            </button>
          ))}
        </>
      )}
    </div>
  )
}
