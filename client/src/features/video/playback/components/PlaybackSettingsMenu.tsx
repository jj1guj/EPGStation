import { useEffect, useRef } from 'react'
import type { PlaybackQualityChoice } from '../playbackQuality'
import styles from '../PlaybackPage.module.css'

/** Which list of the settings menu is open. */
export type PlaybackSettingsView = 'closed' | 'main' | 'quality'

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
  onViewChange,
}: {
  view: PlaybackSettingsView
  quality: PlaybackQualityChoice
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
  const currentName = quality.names[quality.current] ?? ''
  // Taps on the menu must not reach the player, which shows or hides the controls on them.
  const stop = (event: { stopPropagation: () => void }) => {
    event.stopPropagation()
  }

  return (
    <div
      className={styles.settingsMenu}
      data-testid="playback-settings-menu"
      ref={menuRef}
      role="menu"
      aria-label={view === 'quality' ? '画質' : '設定'}
      onPointerDown={stop}
      onPointerMove={stop}
      onPointerUp={stop}
      onClick={stop}
    >
      {view === 'main' ? (
        <button
          className={styles.settingsItem}
          role="menuitem"
          type="button"
          onClick={() => {
            onViewChange('quality')
          }}
        >
          <span className={styles.settingsLabel}>画質</span>
          <span className={styles.settingsValue}>{currentName}</span>
          <span aria-hidden="true" className={styles.playbackIcon} data-playback-icon="next" />
        </button>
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
            <span className={styles.settingsLabel}>画質</span>
          </button>
          {quality.names.map((name, mode) => (
            <button
              aria-checked={mode === quality.current}
              className={styles.settingsItem}
              key={`${mode}-${name}`}
              role="menuitemradio"
              type="button"
              onClick={() => {
                onViewChange('closed')
                if (mode !== quality.current) {
                  quality.onSelect(mode)
                }
              }}
            >
              <span
                aria-hidden="true"
                className={styles.playbackIcon}
                data-playback-icon={mode === quality.current ? 'check' : 'none'}
              />
              <span className={styles.settingsLabel}>{name}</span>
            </button>
          ))}
        </>
      )}
    </div>
  )
}
