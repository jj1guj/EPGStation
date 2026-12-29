import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Hls from 'hls.js'
import { usePlaybackMediaSources } from '@/features/video/playback/hooks/usePlaybackMediaSources'

function renderHls(isRecorded: boolean): Hls {
  const video = document.createElement('video')
  document.body.appendChild(video)
  Object.defineProperty(video, 'play', { configurable: true, value: vi.fn(async () => undefined) })
  const { result } = renderHook(() =>
    usePlaybackMediaSources({
      videoRef: { current: video },
      subtitleAdapterRef: { current: null },
      effectiveMediaUrl: './streamfiles/stream1.m3u8',
      usesHlsJsMediaSource: true,
      usesMpegtsMediaSource: false,
      isRecorded,
    }),
  )
  const hls = result.current.hlsPlayerRef.current
  if (hls === null) {
    throw new Error('hls.js is not created')
  }

  return hls
}

describe('hls.js settings', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it.each([
    ['live', false],
    ['recorded', true],
  ])('[AC 3.16] hands only whole fragments to playback in %s HLS', (_kind, isRecorded) => {
    const hls = renderHls(isRecorded)

    expect(hls.config.progressive).toBe(false)
  })
})
