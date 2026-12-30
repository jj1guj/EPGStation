import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HlsLifecycleController,
  createFetchHlsLifecycleRepository,
} from '@/features/video/playback/playbackLifecycle'
import Hls from 'hls.js'
import {
  attachHlsBandwidth,
  readHlsBandwidth,
  saveHlsBandwidth,
} from '@/features/video/playback/playbackHlsBandwidth'
import { findAudioOnlyPlaylist } from '@/features/video/playback/playbackHlsVariants'
import { clearPrefetchedPlaylists } from '@/features/video/playback/playbackHlsPrefetch'

const MASTER = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:BANDWIDTH=3731200,RESOLUTION=1280x720,CODECS="avc1.4d0020,mp4a.40.2"
stream7-720p.m3u8

#EXT-X-STREAM-INF:BANDWIDTH=105600,CODECS="mp4a.40.2"
stream7-audio.m3u8
`

describe('findAudioOnlyPlaylist', () => {
  it('[AC 6.1] finds the variant without a picture next to the master playlist', () => {
    expect(findAudioOnlyPlaylist(MASTER, './streamfiles/stream7.m3u8')).toBe(
      './streamfiles/stream7-audio.m3u8',
    )
  })

  it('keeps an absolute variant URL', () => {
    const at = (uri: string) =>
      findAudioOnlyPlaylist(
        `#EXTM3U\r\n#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="mp4a.40.2"\r\n${uri}`,
        './a/b.m3u8',
      )

    expect(at('/x/audio.m3u8')).toBe('/x/audio.m3u8')
    expect(at('https://example.test/audio.m3u8')).toBe('https://example.test/audio.m3u8')
  })

  it.each([
    ['a media playlist', '#EXTM3U\n#EXTINF:3,\nstream7-000000000.ts\n'],
    ['a variant without codecs', '#EXT-X-STREAM-INF:BANDWIDTH=1\na.m3u8\n'],
    [
      'a picture without a resolution',
      '#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="avc1.4d0020,mp4a.40.2"\na.m3u8\n',
    ],
    ['a truncated playlist', '#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="mp4a.40.2"\n'],
  ])('returns null for %s', (_name, playlist) => {
    expect(findAudioOnlyPlaylist(playlist, './streamfiles/stream7.m3u8')).toBeNull()
  })
})

describe('HLS lifecycle with an audio-only variant', () => {
  afterEach(() => {
    clearPrefetchedPlaylists()
    vi.useRealTimers()
  })

  function createFetcher(master: () => Promise<Response>) {
    return vi.fn((url: RequestInfo | URL) => {
      if (url === '/start') {
        return Promise.resolve(Response.json({ streamId: 7 }))
      }
      if (url === '/ready') {
        return Promise.resolve(Response.json({ items: [{ streamId: 7, isEnable: true }] }))
      }
      return String(url).endsWith('.m3u8') ? master() : Promise.resolve(Response.json({}))
    })
  }

  async function run(master: () => Promise<Response>, needsAudioPlaylist: boolean) {
    vi.useFakeTimers()
    const fetcher = createFetcher(master)
    const controller = new HlsLifecycleController({
      repository: createFetchHlsLifecycleRepository({
        streamStartUrl: '/start',
        readinessUrl: '/ready',
        needsAudioPlaylist,
        fetcher,
      }),
      readinessPollMs: 100,
      readinessTimeoutMs: 5000,
    })
    const started = controller.start()
    await vi.advanceTimersByTimeAsync(200)

    return { controller, started, fetcher }
  }

  it('[AC 6.1] is ready with the playlist of the sound', async () => {
    const { controller } = await run(async () => new Response(MASTER), true)

    expect(controller.snapshot()).toMatchObject({
      state: 'ready',
      playlistUrl: './streamfiles/stream7.m3u8',
      audioPlaylistUrl: './streamfiles/stream7-audio.m3u8',
    })
    controller.cleanup()
  })

  it.each([
    ['cannot be loaded', async () => Promise.reject(new Error('offline'))],
    ['is missing', async () => new Response('', { status: 404 })],
    ['has one quality', async () => new Response('#EXTM3U\n')],
  ])('is ready without it when the playlist %s', async (_name, master) => {
    const { controller } = await run(master, true)

    expect(controller.snapshot().state).toBe('ready')
    expect(controller.snapshot()).not.toHaveProperty('audioPlaylistUrl')
    controller.cleanup()
  })

  it('does not wait for the playlist when the video carries the sound', async () => {
    const { controller } = await run(() => new Promise(() => undefined), false)

    expect(controller.snapshot().state).toBe('ready')
    expect(controller.snapshot()).not.toHaveProperty('audioPlaylistUrl')
    controller.cleanup()
  })

  it('ignores a playlist that arrives after the playback was closed', async () => {
    let answer: (response: Response) => void = () => undefined
    const { controller, started } = await run(
      () => new Promise((resolve) => (answer = resolve)),
      true,
    )
    expect(controller.snapshot().state).toBe('waiting')
    controller.cleanup()
    answer(new Response(MASTER))
    await started

    expect(controller.snapshot().state).toBe('stopped')
  })

  it('reports a failure when the playlist never arrives', async () => {
    let answer: (response: Response) => void = () => undefined
    const { controller, started } = await run(
      () => new Promise((resolve) => (answer = resolve)),
      true,
    )
    await vi.advanceTimersByTimeAsync(5000)
    await started
    answer(new Response(MASTER))
    await vi.advanceTimersByTimeAsync(0)

    expect(controller.snapshot().state).toBe('error')
  })
})

describe('[AC 3.15] measured HLS bandwidth', () => {
  afterEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('is kept for the next playback', () => {
    expect(readHlsBandwidth()).toBe(5_000_000)
    saveHlsBandwidth(12_345_678.9)
    expect(readHlsBandwidth()).toBe(12_345_679)
  })

  it('ignores unusable values', () => {
    saveHlsBandwidth(NaN)
    saveHlsBandwidth(0)
    expect(localStorage).toHaveLength(0)
    localStorage.setItem('HlsBandwidthEstimate', 'x')
    expect(readHlsBandwidth()).toBe(5_000_000)
  })

  it('works without a usable storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(() => {
      saveHlsBandwidth(1000)
    }).not.toThrow()
    expect(readHlsBandwidth()).toBe(5_000_000)
  })

  describe('attachHlsBandwidth', () => {
    function createHls(levels: { bitrate: number }[], autoLevelEnabled = true) {
      const handlers = new Map<string, () => void>()
      const hls = {
        levels,
        autoLevelEnabled,
        bandwidthEstimate: 5_000_000,
        nextLoadLevel: 2,
        nextAutoLevel: 2,
        on: (event: string, handler: () => void) => handlers.set(event, handler),
      }
      attachHlsBandwidth(hls as unknown as Hls)

      return { hls, emit: (event: string) => handlers.get(event)?.() }
    }
    const LEVELS = [{ bitrate: 985_600 }, { bitrate: 1_790_800 }, { bitrate: 3_731_200 }]

    it('saves the speed with every loaded fragment', () => {
      const { hls, emit } = createHls(LEVELS)
      hls.bandwidthEstimate = 2_000_000
      emit(Hls.Events.FRAG_BUFFERED)

      expect(readHlsBandwidth()).toBe(2_000_000)
    })

    it('starts with the lowest quality when the first fragment is given up', () => {
      const { hls, emit } = createHls(LEVELS)
      emit(Hls.Events.FRAG_LOAD_EMERGENCY_ABORTED)

      expect(hls).toMatchObject({ bandwidthEstimate: 985_600, nextLoadLevel: 0, nextAutoLevel: 0 })
    })

    it('leaves the choice to hls.js afterwards, and for a fixed or single quality', () => {
      const started = createHls(LEVELS)
      started.emit(Hls.Events.FRAG_BUFFERED)
      for (const { hls, emit } of [started, createHls(LEVELS, false), createHls([LEVELS[2]])]) {
        emit(Hls.Events.FRAG_LOAD_EMERGENCY_ABORTED)
        expect(hls.nextLoadLevel).toBe(2)
      }
    })
  })
})
