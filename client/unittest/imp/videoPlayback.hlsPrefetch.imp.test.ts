import { afterEach, describe, expect, it, vi } from 'vitest'
import Hls, { type LoaderCallbacks, type PlaylistLoaderContext } from 'hls.js'
import { HlsLifecycleController } from '@/features/video/playback/playbackLifecycleController'
import { createFetchHlsLifecycleRepository } from '@/features/video/playback/playbackLifecycleRepository'
import {
  clearPrefetchedPlaylists,
  prefetchHlsPlaylists,
  takePrefetchedPlaylist,
} from '@/features/video/playback/playbackHlsPrefetch'
import {
  GrowingPlaylistLoader,
  PrefetchedPlaylistLoader,
} from '@/features/video/playback/playbackHlsPlaylist'

const MASTER = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"',
  'stream7-720p.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=7000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
  'stream7-1080p.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=200000,CODECS="mp4a.40.2"',
  'stream7-audio.m3u8',
  '',
].join('\n')
const MEDIA = '#EXTM3U\n#EXT-X-TARGETDURATION:9\n#EXTINF:3.003,\nstream7-720p-000000000.ts\n'
const abs = (path: string) => new URL(path, document.baseURI).href

function createFetcher(answers: Record<string, () => Promise<Response>> = {}) {
  return vi.fn((url: RequestInfo | URL) => {
    const path = new URL(String(url), document.baseURI).pathname
    const answer = Object.entries(answers).find(([key]) => path.endsWith(key))?.[1]
    if (answer !== undefined) {
      return answer()
    }
    return Promise.resolve(new Response(path.endsWith('7.m3u8') ? MASTER : MEDIA))
  })
}

afterEach(() => {
  clearPrefetchedPlaylists()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('playlist prefetch', () => {
  it('[AC 3.18] reads the master playlist, then every quality playlist in it', async () => {
    const fetcher = createFetcher()

    await expect(prefetchHlsPlaylists('./streamfiles/stream7.m3u8', fetcher)).resolves.toBe(MASTER)
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4))
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      abs('./streamfiles/stream7.m3u8'),
      abs('./streamfiles/stream7-720p.m3u8'),
      abs('./streamfiles/stream7-1080p.m3u8'),
      abs('./streamfiles/stream7-audio.m3u8'),
    ])
    await expect(takePrefetchedPlaylist(abs('./streamfiles/stream7.m3u8'))).resolves.toBe(MASTER)
    await expect(takePrefetchedPlaylist(abs('./streamfiles/stream7-720p.m3u8'))).resolves.toBe(
      MEDIA,
    )
  })

  it('[AC 3.18] reads the master playlist only once for the same stream', async () => {
    const fetcher = createFetcher()

    const first = prefetchHlsPlaylists('./streamfiles/stream7.m3u8', fetcher)
    const second = prefetchHlsPlaylists('./streamfiles/stream7.m3u8', fetcher)

    expect(second).toBe(first)
    await first
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('stream7.m3u8'))).toHaveLength(
      1,
    )
  })

  it('[AC 3.18] hands each playlist over once', async () => {
    await prefetchHlsPlaylists('./streamfiles/stream7.m3u8', createFetcher())

    expect(takePrefetchedPlaylist(abs('./streamfiles/stream7.m3u8'))).toBeDefined()
    expect(takePrefetchedPlaylist(abs('./streamfiles/stream7.m3u8'))).toBeUndefined()
  })

  it('[AC 3.18] drops what is not handed over within 15 seconds', async () => {
    vi.useFakeTimers()
    await prefetchHlsPlaylists('./streamfiles/stream7.m3u8', createFetcher())

    await vi.advanceTimersByTimeAsync(14000)
    expect(takePrefetchedPlaylist(abs('./streamfiles/stream7-720p.m3u8'))).toBeDefined()
    await vi.advanceTimersByTimeAsync(2000)
    expect(takePrefetchedPlaylist(abs('./streamfiles/stream7-1080p.m3u8'))).toBeUndefined()
  })

  it.each([
    ['cannot be loaded', async () => Promise.reject(new Error('offline'))],
    ['is missing', async () => new Response('', { status: 404 })],
  ])('[AC 3.18] gives nothing when the master playlist %s', async (_name, master) => {
    const fetcher = createFetcher({ '7.m3u8': master })

    await expect(prefetchHlsPlaylists('./streamfiles/stream7.m3u8', fetcher)).resolves.toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})

function loadWith(loader: PrefetchedPlaylistLoader, url: string) {
  const onSuccess = vi.fn()
  const context = { url } as PlaylistLoaderContext
  loader.load(
    context,
    {} as never,
    { onSuccess } as unknown as LoaderCallbacks<PlaylistLoaderContext>,
  )

  return { onSuccess, context }
}

function mockServerLoad(data: string) {
  return vi
    .spyOn(Hls.DefaultConfig.loader.prototype, 'load')
    .mockImplementation((...args: unknown[]) => {
      const [context, , callbacks] = args as [
        PlaylistLoaderContext,
        unknown,
        LoaderCallbacks<PlaylistLoaderContext>,
      ]
      callbacks.onSuccess(
        { url: context.url, data },
        new Hls.DefaultConfig.loader(Hls.DefaultConfig).stats,
        context,
        null,
      )
    })
}

describe('playlist loader with prefetched playlists', () => {
  it('[AC 3.18] hands hls.js the prefetched playlist without reading it again', async () => {
    const server = mockServerLoad('from server')
    await prefetchHlsPlaylists('./streamfiles/stream7.m3u8', createFetcher())
    const { onSuccess, context } = loadWith(
      new PrefetchedPlaylistLoader(Hls.DefaultConfig),
      abs('./streamfiles/stream7.m3u8'),
    )

    await vi.waitFor(() => expect(onSuccess).toHaveBeenCalled())
    expect(onSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ url: context.url, data: MASTER }),
      expect.objectContaining({ loaded: MASTER.length }),
      context,
      null,
    )
    expect(server).not.toHaveBeenCalled()
  })

  it('[AC 3.18] waits for a playlist that is still being prefetched', async () => {
    let answer: (response: Response) => void = () => undefined
    const fetcher = createFetcher({
      '720p.m3u8': () => new Promise((resolve) => (answer = resolve)),
    })
    await prefetchHlsPlaylists('./streamfiles/stream7.m3u8', fetcher)
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4))
    const { onSuccess } = loadWith(
      new PrefetchedPlaylistLoader(Hls.DefaultConfig),
      abs('./streamfiles/stream7-720p.m3u8'),
    )
    await Promise.resolve()
    expect(onSuccess).not.toHaveBeenCalled()

    answer(new Response(MEDIA))

    await vi.waitFor(() =>
      expect(onSuccess).toHaveBeenCalledWith(
        expect.objectContaining({ data: MEDIA }),
        expect.anything(),
        expect.anything(),
        null,
      ),
    )
  })

  it('[AC 3.18] reads the playlist from the server when it could not be prefetched', async () => {
    const server = mockServerLoad(MEDIA)
    await prefetchHlsPlaylists(
      './streamfiles/stream7.m3u8',
      createFetcher({ '720p.m3u8': async () => new Response('', { status: 404 }) }),
    )
    const { onSuccess } = loadWith(
      new PrefetchedPlaylistLoader(Hls.DefaultConfig),
      abs('./streamfiles/stream7-720p.m3u8'),
    )

    await vi.waitFor(() => expect(server).toHaveBeenCalledTimes(1))
    expect(onSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ data: MEDIA }),
      expect.anything(),
      expect.anything(),
      null,
    )
  })

  it('[AC 3.18] reads from the server a playlist that was not prefetched', () => {
    const server = mockServerLoad(MEDIA)

    loadWith(new PrefetchedPlaylistLoader(Hls.DefaultConfig), abs('./streamfiles/stream9.m3u8'))

    expect(server).toHaveBeenCalledTimes(1)
  })

  it('[AC 3.18] does not hand over a prefetched playlist after hls.js aborted the load', async () => {
    let answer: (response: Response) => void = () => undefined
    const fetcher = createFetcher({
      '720p.m3u8': () => new Promise((resolve) => (answer = resolve)),
    })
    await prefetchHlsPlaylists('./streamfiles/stream7.m3u8', fetcher)
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4))
    const loader = new PrefetchedPlaylistLoader(Hls.DefaultConfig)
    const { onSuccess } = loadWith(loader, abs('./streamfiles/stream7-720p.m3u8'))

    loader.abort()
    answer(new Response(MEDIA))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(onSuccess).not.toHaveBeenCalled()
  })

  it('[AC 3.17] shortens the target duration of a prefetched recording playlist', async () => {
    await prefetchHlsPlaylists('./streamfiles/stream7.m3u8', createFetcher())
    await vi.waitFor(() =>
      expect(takePrefetchedPlaylist(abs('./streamfiles/stream7-audio.m3u8'))).toBeDefined(),
    )
    const { onSuccess } = loadWith(
      new GrowingPlaylistLoader(Hls.DefaultConfig),
      abs('./streamfiles/stream7-720p.m3u8'),
    )

    await vi.waitFor(() =>
      expect(onSuccess).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.stringContaining('#EXT-X-TARGETDURATION:2') }),
        expect.anything(),
        expect.anything(),
        null,
      ),
    )
  })
})

describe('HLS lifecycle with playlist prefetch', () => {
  async function run(fetcher: ReturnType<typeof createFetcher>, needsAudioPlaylist: boolean) {
    vi.useFakeTimers()
    const all = vi.fn((url: RequestInfo | URL) => {
      if (url === '/start') {
        return Promise.resolve(Response.json({ streamId: 7 }))
      }
      if (url === '/ready') {
        return Promise.resolve(Response.json({ items: [{ streamId: 7, isEnable: true }] }))
      }
      return fetcher(url)
    })
    const controller = new HlsLifecycleController({
      repository: createFetchHlsLifecycleRepository({
        streamStartUrl: '/start',
        readinessUrl: '/ready',
        needsAudioPlaylist,
        fetcher: all as unknown as typeof fetch,
      }),
      readinessPollMs: 100,
      readinessTimeoutMs: 5000,
    })
    void controller.start()
    await vi.advanceTimersByTimeAsync(200)

    return controller
  }

  it('[AC 3.18] starts reading the playlists when the stream is ready, without waiting for them', async () => {
    const fetcher = createFetcher({ '7.m3u8': () => new Promise(() => undefined) })
    const controller = await run(fetcher, false)

    expect(controller.snapshot().state).toBe('ready')
    expect(fetcher).toHaveBeenCalledWith(abs('./streamfiles/stream7.m3u8'))
    controller.cleanup()
  })

  it('[AC 3.18] reads the master playlist once on iPhone and iPad, and keeps it for hls.js', async () => {
    const fetcher = createFetcher()
    const controller = await run(fetcher, true)

    expect(controller.snapshot()).toMatchObject({
      state: 'ready',
      audioPlaylistUrl: './streamfiles/stream7-audio.m3u8',
    })
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('stream7.m3u8'))).toHaveLength(
      1,
    )
    await expect(takePrefetchedPlaylist(abs('./streamfiles/stream7.m3u8'))).resolves.toBe(MASTER)
    controller.cleanup()
  })
})
