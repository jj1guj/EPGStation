import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  readResumeSeconds,
  savePlaybackPosition,
} from '@/features/video/playback/recordedPlaybackPositions'
import {
  findPlayer,
  getVideo,
  mockHlsFetch,
  readyVideo,
  renderPlayback,
  setVideoCurrentTime,
  setVideoDuration,
  stubMediaPlayback,
} from './support/videoPlaybackSpecSupport'

const DIRECT = '/#/recorded/watch?videoId=201'
const STREAMING = '/#/recorded/streaming/201?streamingType=webm&fileType=encoded&mode=0'

function saveAt(position: number) {
  savePlaybackPosition({
    videoFileId: 201,
    recordedId: 101,
    path: '/recorded/watch?videoId=201',
    position,
    duration: 1800,
    isInProgressRecording: false,
  })
}

async function open(hash: string) {
  renderPlayback({ hash })
  await findPlayer()
  const video = getVideo()
  Object.defineProperty(video, 'currentTime', { configurable: true, value: 0, writable: true })
  setVideoDuration(video, 1800)
  act(() => {
    fireEvent.loadedMetadata(video)
  })
  readyVideo(video)
  return video
}

function play(video: HTMLVideoElement) {
  act(() => {
    fireEvent.play(video)
  })
}

describe('resuming a recording', () => {
  let hidden = false

  beforeEach(() => {
    localStorage.clear()
    hidden = false
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
    stubMediaPlayback()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('[AC 7.4] [AC 7.5] starts a recording where it was left, and over again on request', async () => {
    saveAt(603)
    const video = await open(DIRECT)
    expect(video.currentTime).toBe(600)
    expect(screen.getByTestId('playback-resume-notice')).toHaveTextContent('10:00 から再生')
    fireEvent.click(screen.getByRole('button', { name: '最初から再生' }))
    expect(video.currentTime).toBe(0)
    expect(screen.queryByTestId('playback-resume-notice')).toBeNull()
  })

  it('[AC 7.4] loads a recording played directly from the saved position', async () => {
    saveAt(603)
    renderPlayback({ hash: DIRECT })
    await findPlayer()
    expect(getVideo().getAttribute('src')).toMatch(/\/videos\/201#t=600$/)
  })

  it('[AC 7.4] does not seek when the browser has started at the fragment', async () => {
    saveAt(603)
    renderPlayback({ hash: DIRECT })
    await findPlayer()
    const video = getVideo()
    const seeks: number[] = []
    let time = 600.2
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      get: () => time,
      set: (value: number) => {
        seeks.push(value)
        time = value
      },
    })
    setVideoDuration(video, 1800)
    act(() => {
      fireEvent.loadedMetadata(video)
    })
    expect(seeks).toEqual([])
    expect(screen.getByTestId('playback-resume-notice')).toHaveTextContent('10:00 から再生')
  })

  it('[AC 7.4] loads a recording without a saved position from its start', async () => {
    renderPlayback({ hash: DIRECT })
    await findPlayer()
    expect(getVideo().getAttribute('src')).toMatch(/\/videos\/201$/)
  })

  it('[AC 7.4] seeks only once', async () => {
    saveAt(603)
    const video = await open(DIRECT)
    setVideoCurrentTime(video, 900)
    act(() => {
      fireEvent.loadedMetadata(video)
    })
    expect(video.currentTime).toBe(900)
  })

  it('[AC 7.4] starts a stream at the saved position', async () => {
    saveAt(603)
    const { calls } = mockHlsFetch()
    const video = await open(STREAMING)
    expect(video.getAttribute('src')).toContain('ss=600')
    expect(video.currentTime).toBe(0)
    play(video)
    setVideoCurrentTime(video, 20)
    expect(readResumeSeconds(201)).toBe(617)
    fireEvent.click(screen.getByRole('button', { name: '最初から再生' }))
    await waitFor(() => {
      expect(getVideo().getAttribute('src')).toContain('ss=0')
    })
    expect(calls).toBeDefined()
  })

  it('[AC 7.5] hides the notice 8 seconds after playback began', async () => {
    saveAt(603)
    const video = await open(DIRECT)
    vi.useFakeTimers()
    act(() => {
      vi.advanceTimersByTime(20_000)
    })
    expect(screen.getByTestId('playback-resume-notice')).toBeInTheDocument()
    play(video)
    act(() => {
      vi.advanceTimersByTime(8000)
    })
    expect(screen.queryByTestId('playback-resume-notice')).toBeNull()
  })

  it('[AC 7.1] [AC 7.2] saves while playing, in steps of 5 seconds', async () => {
    const video = await open(DIRECT)
    expect(screen.queryByTestId('playback-resume-notice')).toBeNull()
    play(video)
    setVideoCurrentTime(video, 100)
    expect(readResumeSeconds(201)).toBe(97)
    setVideoCurrentTime(video, 104)
    expect(readResumeSeconds(201)).toBe(97)
    setVideoCurrentTime(video, 105)
    expect(readResumeSeconds(201)).toBe(102)
    setVideoCurrentTime(video, 60)
    expect(readResumeSeconds(201)).toBe(57)
  })

  it.each([
    [
      'on a pause',
      () => {
        fireEvent.pause(getVideo())
      },
    ],
    [
      'when the page is hidden',
      () => {
        document.dispatchEvent(new Event('visibilitychange'))
        expect(readResumeSeconds(201)).toBe(97)
        hidden = true
        document.dispatchEvent(new Event('visibilitychange'))
      },
    ],
    [
      'when the page goes away',
      () => {
        window.dispatchEvent(new Event('pagehide'))
      },
    ],
    [
      'when the player is left',
      () => {
        cleanup()
      },
    ],
  ])('[AC 7.1] saves %s', async (_name, leave) => {
    const video = await open(DIRECT)
    play(video)
    setVideoCurrentTime(video, 100)
    setVideoCurrentTime(video, 104)
    act(leave)
    expect(readResumeSeconds(201)).toBe(101)
  })

  it('[AC 7.2] keeps the position when the recording is closed before it has moved', async () => {
    saveAt(603)
    const video = await open(DIRECT)
    play(video)
    setVideoCurrentTime(video, 600.9)
    cleanup()
    expect(readResumeSeconds(201)).toBe(600)
  })

  it('[AC 7.2] does not save a position that is only previewed', async () => {
    const video = await open(DIRECT)
    play(video)
    setVideoCurrentTime(video, 100)
    fireEvent.change(screen.getByRole('slider', { name: /再生位置|シーク/ }), {
      target: { value: '900' },
    })
    window.dispatchEvent(new Event('pagehide'))
    expect(readResumeSeconds(201)).toBe(97)
  })
})
