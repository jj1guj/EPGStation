import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Hls, { type LoaderCallbacks, type PlaylistLoaderContext } from 'hls.js'
import { usePlaybackMediaSources } from '@/features/video/playback/hooks/usePlaybackMediaSources'
import {
  GrowingPlaylistLoader,
  PrefetchedPlaylistLoader,
  shortenGrowingPlaylistReload,
} from '@/features/video/playback/playbackHlsPlaylist'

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

  it('[AC 3.17][AC 3.18] reads a recording playlist through the growing loader, and a live one through the prefetched loader', () => {
    expect(renderHls(true).config.pLoader).toBe(GrowingPlaylistLoader)
    expect(renderHls(false).config.pLoader).toBe(PrefetchedPlaylistLoader)
  })
})

const growing = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-TARGETDURATION:9',
  '#EXT-X-MEDIA-SEQUENCE:0',
  '#EXTINF:8.541867,',
  'stream1-1080p-000000000.ts',
  '',
].join('\n')

describe('playlist reload of a recording that is being converted', () => {
  it('[AC 3.17] makes a playlist without an end be read again every 2 seconds', () => {
    expect(shortenGrowingPlaylistReload(growing)).toBe(
      growing.replace('#EXT-X-TARGETDURATION:9', '#EXT-X-TARGETDURATION:2'),
    )
  })

  it('[AC 3.17] leaves a playlist that has its end as it is', () => {
    const ended = `${growing}#EXT-X-ENDLIST\n`

    expect(shortenGrowingPlaylistReload(ended)).toBe(ended)
  })

  it('[AC 3.17] leaves a master playlist as it is', () => {
    const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000\nstream1-1080p.m3u8\n'

    expect(shortenGrowingPlaylistReload(master)).toBe(master)
  })

  it('[AC 3.17] does not lengthen a target duration that is already short', () => {
    const short = growing.replace('#EXT-X-TARGETDURATION:9', '#EXT-X-TARGETDURATION:1')

    expect(shortenGrowingPlaylistReload(short)).toBe(short)
  })
})

describe('playlist loader of a recording', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('[AC 3.17] hands hls.js the loaded playlist with the shortened target duration', () => {
    vi.spyOn(Hls.DefaultConfig.loader.prototype, 'load').mockImplementation(
      (...args: unknown[]) => {
        const [context, , callbacks] = args as [
          PlaylistLoaderContext,
          unknown,
          LoaderCallbacks<PlaylistLoaderContext>,
        ]
        callbacks.onSuccess(
          { url: context.url, data: growing },
          new Hls.DefaultConfig.loader(Hls.DefaultConfig).stats,
          context,
          null,
        )
      },
    )
    const onSuccess = vi.fn()
    const context = { url: 'stream1-1080p.m3u8' } as PlaylistLoaderContext
    const loader = new GrowingPlaylistLoader(Hls.DefaultConfig)

    loader.load(
      context,
      {} as never,
      { onSuccess } as unknown as LoaderCallbacks<PlaylistLoaderContext>,
    )

    expect(onSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.stringContaining('#EXT-X-TARGETDURATION:2') }),
      expect.anything(),
      context,
      null,
    )
    expect(loader.context).toBe(context)
  })
})
