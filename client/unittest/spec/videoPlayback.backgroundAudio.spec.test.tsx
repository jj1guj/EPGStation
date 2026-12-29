import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlaybackPlayerContainer } from '@/features/video/playback/PlaybackShell'
import { mockHlsFetch, stubMediaPlayback } from './support/videoPlaybackSpecSupport'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15'

function renderRecorded(mediaUrl = './api/videos/1') {
  return render(
    <PlaybackPlayerContainer
      kind="recorded-direct"
      mediaUrl={mediaUrl}
      sourceKind="direct-video"
    />,
  )
}

function elements(container: HTMLElement) {
  return {
    audio: container.querySelector('audio') as HTMLAudioElement,
    video: container.querySelector('video') as HTMLVideoElement,
  }
}

describe('background playback on iPhone and iPad', () => {
  let play: ReturnType<typeof stubMediaPlayback>['play']

  beforeEach(() => {
    play = stubMediaPlayback().play
    Object.defineProperty(HTMLMediaElement.prototype, 'load', {
      configurable: true,
      value: vi.fn(),
    })
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('[AC 6.1] carries the sound of a recording in an audio element', () => {
    const { container } = renderRecorded()
    const { audio, video } = elements(container)
    expect(audio).toHaveAttribute('src', './api/videos/1/audio')
    expect(video).toHaveAttribute('src', './api/videos/1')
    expect(video.muted).toBe(true)
    expect(audio.muted).toBe(false)
  })

  it('[AC 7.4] loads the sound from the saved position too', () => {
    const { container } = render(
      <PlaybackPlayerContainer
        kind="recorded-direct"
        mediaUrl="./api/videos/1"
        sourceKind="direct-video"
        recordedTarget={{
          videoFileId: 1,
          recordedId: 1,
          path: '/recorded/watch?videoId=1',
          resumeSeconds: 600,
          showsResumeNotice: true,
        }}
      />,
    )
    const { audio, video } = elements(container)
    expect(video).toHaveAttribute('src', './api/videos/1#t=600')
    expect(audio).toHaveAttribute('src', './api/videos/1/audio#t=600')
  })

  it('[AC 6.1] keeps a single video element elsewhere', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0)')
    const { audio, video } = elements(renderRecorded().container)
    expect(audio).toBeNull()
    expect(video.muted).toBe(false)
  })

  it('[AC 6.1] keeps a single video element for WebM/MP4 streaming', () => {
    const { container } = render(
      <PlaybackPlayerContainer
        kind="recorded-streaming"
        mediaUrl="./api/streams/recorded/1/mp4?mode=0"
        sourceKind="direct-stream"
        streamingType="mp4"
      />,
    )
    expect(elements(container).audio).toBeNull()
  })

  it('[AC 6.2] shows the state of the audio, not of the video', () => {
    const { container } = renderRecorded()
    const { audio, video } = elements(container)
    fireEvent.loadedData(video)
    fireEvent.play(audio)
    expect(screen.getAllByRole('button', { name: '一時停止' }).length).toBeGreaterThan(0)

    fireEvent.pause(video)
    expect(screen.getAllByRole('button', { name: '一時停止' }).length).toBeGreaterThan(0)

    fireEvent.pause(audio)
    expect(screen.getAllByRole('button', { name: '再生' }).length).toBeGreaterThan(0)
  })

  it('[AC 6.2] mutes the audio and leaves the video muted', () => {
    const { container } = renderRecorded()
    const { audio, video } = elements(container)
    fireEvent.loadedData(video)
    fireEvent.keyDown(screen.getByTestId('video-player-container'), { key: 'm' })
    expect(audio.muted).toBe(true)
    fireEvent.keyDown(screen.getByTestId('video-player-container'), { key: 'm' })
    expect(audio.muted).toBe(false)
    expect(video.muted).toBe(true)
  })

  it('[AC 6.7] starts the audio from the play button', () => {
    const { container } = renderRecorded()
    const { audio, video } = elements(container)
    fireEvent.loadedData(video)
    play.mockClear()
    fireEvent.keyDown(screen.getByTestId('video-player-container'), { key: 'k' })
    expect(play.mock.contexts).toContain(audio)
  })

  it('[AC 6.1] uses the recording itself when its audio cannot be loaded alone', () => {
    const { container } = renderRecorded()
    const { audio, video } = elements(container)
    act(() => {
      audio.dispatchEvent(new Event('error'))
    })
    expect(audio).toHaveAttribute('src', './api/videos/1')
    expect(video.muted).toBe(true)
  })

  it('[AC 6.1] plays an HLS stream with its own media URL', async () => {
    vi.useFakeTimers()
    mockHlsFetch({ streamId: 12 })
    const { container } = render(
      <PlaybackPlayerContainer
        kind="recorded-streaming"
        sourceKind="hls-stream"
        streamingType="hls"
        streamStartUrl="./api/streams/recorded/1/hls?mode=0&ss=0"
        readinessUrl="./api/streams?isHalfWidth=true"
      />,
    )
    await act(() => vi.advanceTimersByTimeAsync(1000))
    const { audio } = elements(container)
    expect(audio).toHaveAttribute('src', './streamfiles/stream12.m3u8')
  })

  it('[AC 6.6] returns to the video alone when the audio fails', () => {
    const { container } = renderRecorded()
    const { audio, video } = elements(container)
    act(() => {
      audio.dispatchEvent(new Event('error'))
      audio.dispatchEvent(new Event('error'))
    })
    expect(video.muted).toBe(false)
    expect(audio).not.toHaveAttribute('src')
    fireEvent.loadedData(video)
    fireEvent.play(video)
    expect(screen.getAllByRole('button', { name: '一時停止' }).length).toBeGreaterThan(0)
  })

  it('[AC 6.6] lets the video go on alone when it was playing', () => {
    const { container } = renderRecorded()
    const { audio, video } = elements(container)
    Object.defineProperty(audio, 'paused', { configurable: true, value: false })
    play.mockClear()
    act(() => {
      audio.dispatchEvent(new Event('error'))
      audio.dispatchEvent(new Event('error'))
    })
    expect(play.mock.contexts.at(-1)).toBe(video)
  })

  it('keeps the same audio element when the media URL changes', () => {
    const { container, rerender } = renderRecorded()
    const { audio } = elements(container)
    rerender(
      <PlaybackPlayerContainer
        kind="recorded-direct"
        mediaUrl="./api/videos/2"
        sourceKind="direct-video"
      />,
    )
    expect(elements(container).audio).toBe(audio)
    expect(audio).toHaveAttribute('src', './api/videos/2/audio')
  })
})
