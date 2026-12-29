import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PlaybackPlayerContainer } from '@/features/video/playback/PlaybackShell'
import { stubMediaPlayback } from './support/videoPlaybackSpecSupport'

function renderPlayer(props: Partial<Parameters<typeof PlaybackPlayerContainer>[0]> = {}) {
  render(<PlaybackPlayerContainer kind="recorded" mediaUrl="./api/videos/1" {...props} />)
  const video = screen.getByTestId('video-player-container').querySelector('video')
  if (video === null) {
    throw new Error('video element is not mounted')
  }
  let height = 0
  Object.defineProperty(video, 'videoHeight', { configurable: true, get: () => height })
  const setHeight = (next: number, eventName: 'loadedMetadata' | 'resize' | 'emptied') => {
    height = next
    act(() => {
      if (eventName === 'resize') {
        video.dispatchEvent(new Event('resize'))
      } else if (eventName === 'emptied') {
        fireEvent.emptied(video)
      } else {
        fireEvent.loadedMetadata(video)
      }
    })
  }

  return { setHeight }
}

describe('playback resolution label', () => {
  beforeEach(() => {
    stubMediaPlayback()
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('[AC 9.1] shows nothing until the video has a picture size', () => {
    renderPlayer()

    expect(screen.queryByTestId('playback-resolution')).not.toBeInTheDocument()
  })

  it('[AC 9.1] shows the picture height of the video once its metadata is loaded', () => {
    const { setHeight } = renderPlayer()

    setHeight(1080, 'loadedMetadata')

    expect(screen.getByTestId('playback-resolution')).toHaveTextContent(/^1080p$/)
  })

  it('[AC 9.1] shows the picture height in live playback', () => {
    const { setHeight } = renderPlayer({ kind: 'live' })

    setHeight(720, 'loadedMetadata')

    expect(screen.getByTestId('playback-resolution')).toHaveTextContent(/^720p$/)
  })

  it('[AC 9.2] follows the picture height when the quality changes', () => {
    const { setHeight } = renderPlayer()
    setHeight(1080, 'loadedMetadata')

    setHeight(480, 'resize')
    expect(screen.getByTestId('playback-resolution')).toHaveTextContent(/^480p$/)

    setHeight(720, 'resize')
    expect(screen.getByTestId('playback-resolution')).toHaveTextContent(/^720p$/)
  })

  it('[AC 9.2] hides the label while a reopened stream has no picture yet', () => {
    const { setHeight } = renderPlayer()
    setHeight(1080, 'loadedMetadata')

    setHeight(0, 'emptied')

    expect(screen.queryByTestId('playback-resolution')).not.toBeInTheDocument()
  })

  it('[AC 9.3] keeps showing the label while the controls are hidden', () => {
    const { setHeight } = renderPlayer({ initialControlsVisible: false })

    setHeight(1080, 'loadedMetadata')

    expect(screen.getByTestId('playback-resolution')).toHaveTextContent(/^1080p$/)
  })
})
