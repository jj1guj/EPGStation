import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlaybackControlsOverlay } from '@/features/video/playback/components/PlaybackControlsOverlay'
import type { PlaybackSettingsView } from '@/features/video/playback/components/PlaybackSettingsMenu'
import { useRecordedPlaybackTarget } from '@/features/video/playback/hooks/useRecordedPlaybackPosition'
import { resolvePlaybackControlVisibility } from '@/features/video/playback/playbackControls'
import {
  buildQualitySwitchPath,
  readQualitySwitchSeconds,
  resolveLiveQualityNames,
  resolveRecordedQualityNames,
  type PlaybackQualityChoice,
} from '@/features/video/playback/playbackQuality'
import { resolveSubtitleRendererContract } from '@/features/video/playback/playbackSettings'
import { savePlaybackPosition } from '@/features/video/playback/recordedPlaybackPositions'

const noop = () => undefined

function Controls({
  quality,
  audioDelay,
  onPlayerPointerUp,
}: {
  quality?: PlaybackQualityChoice
  audioDelay?: PlaybackQualityChoice
  onPlayerPointerUp?: () => void
}) {
  const [view, setView] = useState<PlaybackSettingsView>('closed')

  return (
    <section data-testid="player" onPointerUp={onPlayerPointerUp}>
      <PlaybackControlsOverlay
        controlVisibility={resolvePlaybackControlVisibility({
          duration: 0,
          currentTime: 0,
          isLive: true,
          liveWindow: null,
          viewportWidth: 390,
          isMobilePlatform: true,
          canLockOrientation: false,
          isPictureInPictureEnabled: false,
          hasSubtitleTrack: false,
        })}
        subtitleContract={resolveSubtitleRendererContract({
          sourceKind: 'hls-stream',
          streamingType: 'hls',
          isForceEnableSubtitleStroke: true,
          isShowSubtitle: false,
          hasSubtitleTrack: false,
        })}
        isFullscreen
        isPaused={false}
        playbackRate={1}
        volume={1}
        volumeLabel="VOL+"
        volumeIcon="volume-high"
        seekBarMin={0}
        seekBarMax={0}
        seekBarValue={0}
        pendingSeekTime={null}
        rangeSeekElementRef={{ current: null }}
        onRotateScreen={noop}
        onSeekBy={noop}
        onSeekToLiveEdge={noop}
        onTogglePlay={noop}
        onSetPlaybackRate={noop}
        onPreviewSeekBarTime={noop}
        onCommitSeekBarTime={noop}
        onCancelSeekBarPreview={noop}
        onToggleMute={noop}
        onVolumeInput={noop}
        onToggleSubtitle={noop}
        onEnterPictureInPicture={noop}
        onToggleFullscreen={noop}
        quality={quality}
        audioDelay={audioDelay}
        settingsView={view}
        onSettingsViewChange={setView}
      />
    </section>
  )
}

const names = ['自動', '1080p', '720p']

function renderControls(current = 1) {
  const onSelect = vi.fn()
  render(<Controls quality={{ names, current, onSelect }} />)
  const gear = screen.getByRole('button', { name: '設定' })
  const open = () => {
    fireEvent.click(gear)
    fireEvent.click(screen.getByRole('menuitem', { name: /画質/ }))
  }

  return { onSelect, gear, open }
}

describe('[AC 8.7] audio delay menu', () => {
  const delays = ['なし', '0.1秒', '0.2秒', '0.3秒', '0.4秒']

  it('[AC 8.1] offers the gear while the audio element plays the sound, without qualities', () => {
    render(<Controls audioDelay={{ names: delays, current: 0, onSelect: noop }} />)

    fireEvent.click(screen.getByRole('button', { name: '設定' }))
    const items = within(screen.getByRole('menu', { name: '設定' })).getAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual(['音の遅れなし'])
  })

  it('[AC 8.2] lists the quality and the audio delay', () => {
    render(
      <Controls
        quality={{ names, current: 1, onSelect: noop }}
        audioDelay={{ names: delays, current: 2, onSelect: noop }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '設定' }))
    const items = within(screen.getByRole('menu', { name: '設定' })).getAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual(['画質1080p', '音の遅れ0.2秒'])
  })

  it('[AC 8.7] shows the delays with the current one checked, and saves the chosen one', () => {
    const onSelect = vi.fn()
    render(<Controls audioDelay={{ names: delays, current: 2, onSelect }} />)
    fireEvent.click(screen.getByRole('button', { name: '設定' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /音の遅れ/ }))

    expect(screen.getByRole('menu', { name: '音の遅れ' })).toBeInTheDocument()
    const items = screen.getAllByRole('menuitemradio')
    expect(items.map((item) => item.textContent)).toEqual(delays)
    expect(items[2]).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(screen.getByRole('menuitemradio', { name: '0.3秒' }))
    expect(onSelect).toHaveBeenCalledWith(3)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })
})

describe('[AC 8] quality menu', () => {
  it('[AC 8.1] offers the gear only with more than one quality', () => {
    const { unmount } = render(
      <Controls quality={{ names: ['1080p'], current: 0, onSelect: noop }} />,
    )
    expect(screen.queryByRole('button', { name: '設定' })).not.toBeInTheDocument()
    unmount()
    render(<Controls />)
    expect(screen.queryByRole('button', { name: '設定' })).not.toBeInTheDocument()
  })

  it('[AC 8.1] puts the gear before the fullscreen button', () => {
    renderControls()
    const buttons = screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))
    expect(buttons.indexOf('設定')).toBe(buttons.indexOf('フルスクリーン終了') - 1)
  })

  it('[AC 8.2] shows the current quality, then the qualities with the current one checked', () => {
    const { gear } = renderControls()
    expect(screen.queryByTestId('playback-settings-menu')).not.toBeInTheDocument()
    fireEvent.click(gear)
    expect(gear).toHaveAttribute('aria-expanded', 'true')
    const menu = screen.getByRole('menu', { name: '設定' })
    expect(within(menu).getByRole('menuitem')).toHaveTextContent('画質1080p')

    fireEvent.click(within(menu).getByRole('menuitem'))
    const items = screen.getAllByRole('menuitemradio')
    expect(items.map((item) => item.textContent)).toEqual(names)
    expect(items.map((item) => item.getAttribute('aria-checked'))).toEqual([
      'false',
      'true',
      'false',
    ])
    expect(screen.getByTestId('player')).toContainElement(screen.getByRole('menu'))

    fireEvent.click(screen.getByRole('menuitem', { name: '戻る' }))
    expect(screen.getByRole('menu', { name: '設定' })).toBeInTheDocument()
  })

  it('[AC 8.3] switches to another quality and closes', () => {
    const { onSelect, open } = renderControls()
    open()
    fireEvent.click(screen.getByRole('menuitemradio', { name: '自動' }))
    expect(onSelect).toHaveBeenCalledWith(0)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('[AC 8.3] only closes for the current quality', () => {
    const { onSelect, open } = renderControls()
    open()
    fireEvent.click(screen.getByRole('menuitemradio', { name: '1080p' }))
    expect(onSelect).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('[AC 8.2] closes on Escape, outside the menu, and on the gear', () => {
    const { gear } = renderControls()
    fireEvent.click(gear)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    fireEvent.click(gear)
    fireEvent.pointerDown(screen.getByRole('menu'))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.pointerDown(screen.getByTestId('player'))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    fireEvent.click(gear)
    fireEvent.pointerDown(gear)
    fireEvent.click(gear)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('keeps taps on the menu from the player', () => {
    const onPlayerPointerUp = vi.fn()
    render(
      <Controls
        quality={{ names, current: 0, onSelect: noop }}
        onPlayerPointerUp={onPlayerPointerUp}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '設定' }))
    fireEvent.pointerUp(screen.getByRole('menu'))
    expect(onPlayerPointerUp).not.toHaveBeenCalled()
  })
})

describe('[AC 8] quality helpers', () => {
  const streamConfig = {
    live: { ts: { hls: names, m2ts: [{ name: 'a' }, { name: 'b' }] } },
    recorded: { encoded: { hls: ['720p', '480p'] } },
  }

  it('lists the qualities of the playback type', () => {
    expect(resolveLiveQualityNames(streamConfig, 'hls')).toEqual(names)
    expect(resolveLiveQualityNames(streamConfig, 'm2ts')).toEqual(['a', 'b'])
    expect(resolveLiveQualityNames(streamConfig, 'webm')).toEqual([])
    expect(resolveLiveQualityNames(undefined, 'hls')).toEqual([])
    expect(resolveRecordedQualityNames(streamConfig, 'encoded', 'hls')).toEqual(['720p', '480p'])
    expect(resolveRecordedQualityNames(streamConfig, 'ts', 'hls')).toEqual([])
  })

  it('[AC 8.3] keeps the route and replaces the mode', () => {
    expect(
      buildQualitySwitchPath('/onair/watch', '?type=hls&channel=3&mode=1&timestamp=9', 0),
    ).toBe('/onair/watch?type=hls&channel=3&mode=0')
  })

  it('reads only a usable position from the router state', () => {
    expect(readQualitySwitchSeconds({ qualitySwitchSeconds: 42 })).toBe(42)
    expect(readQualitySwitchSeconds({ qualitySwitchSeconds: -1 })).toBeNull()
    expect(readQualitySwitchSeconds({ qualitySwitchSeconds: '42' })).toBeNull()
    expect(readQualitySwitchSeconds(null)).toBeNull()
  })
})

describe('[AC 8.4] a recording after a switch of quality', () => {
  afterEach(() => {
    localStorage.clear()
  })

  it('starts where the last quality left off, without the resume notice', () => {
    savePlaybackPosition({
      videoFileId: 5,
      recordedId: 1,
      position: 600,
      duration: 1800,
      path: '/recorded/streaming/5?mode=0',
      isInProgressRecording: false,
    })
    const route = { videoFileId: 5, recordedId: 1 }
    const { result, rerender } = renderHook(
      ({ state }: { state: unknown }) =>
        useRecordedPlaybackTarget(route, '/recorded/streaming/5', '?mode=1', state),
      { initialProps: { state: { qualitySwitchSeconds: 12 } as unknown } },
    )
    expect(result.current).toMatchObject({ resumeSeconds: 12, showsResumeNotice: false })

    act(() => {
      rerender({ state: null })
    })
    expect(result.current).toMatchObject({ resumeSeconds: 597, showsResumeNotice: true })
  })
})
