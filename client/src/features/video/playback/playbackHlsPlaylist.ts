import Hls, { LoadStats } from 'hls.js'
import type {
  HlsConfig,
  Loader,
  LoaderCallbacks,
  LoaderConfiguration,
  LoaderContext,
  LoaderStats,
  PlaylistLoaderContext,
} from 'hls.js'
import { takePrefetchedPlaylist } from './playbackHlsPrefetch'

/** Seconds between two reads of a recording playlist that is still being written. */
const GROWING_TARGET_DURATION = 2
const TARGET_DURATION = /^#EXT-X-TARGETDURATION:(\d+)/m

/**
 * hls.js reads a playlist without `#EXT-X-ENDLIST` again only every `#EXT-X-TARGETDURATION`
 * seconds, and a recording is cut at its keyframes, about 8.5 seconds apart. Given a shorter
 * target duration, hls.js finds the converted fragments about every 2 seconds
 * (requirements.md 3.17).
 */
export function shortenGrowingPlaylistReload(playlist: string): string {
  if (playlist.includes('#EXT-X-ENDLIST')) {
    return playlist
  }

  return playlist.replace(TARGET_DURATION, (line, seconds: string) =>
    Number(seconds) > GROWING_TARGET_DURATION
      ? `#EXT-X-TARGETDURATION:${GROWING_TARGET_DURATION}`
      : line,
  )
}

/**
 * The playlist loader of HLS: a playlist prefetched when the stream got ready is handed over as
 * it is, and any other is read by hls.js's own loader (requirements.md 3.18).
 */
export class PrefetchedPlaylistLoader implements Loader<PlaylistLoaderContext> {
  context: PlaylistLoaderContext | null = null
  private readonly loader: Loader<LoaderContext>
  private prefetchedStats: LoadStats | null = null
  private isAborted = false

  constructor(config: HlsConfig) {
    this.loader = new Hls.DefaultConfig.loader(config)
  }

  get stats(): LoaderStats {
    return this.prefetchedStats ?? this.loader.stats
  }

  /** What hls.js is given in place of the playlist text. */
  protected transform(playlist: string): string {
    return playlist
  }

  load(
    context: PlaylistLoaderContext,
    config: LoaderConfiguration,
    callbacks: LoaderCallbacks<PlaylistLoaderContext>,
  ): void {
    this.context = context
    this.isAborted = false
    this.prefetchedStats = null
    const prefetched = takePrefetchedPlaylist(context.url)
    if (prefetched === undefined) {
      this.loadFromServer(context, config, callbacks)
      return
    }
    const stats = new LoadStats()
    stats.loading.start = performance.now()
    this.prefetchedStats = stats
    void prefetched.then((text) => {
      if (this.isAborted) {
        return
      }
      if (text === null) {
        this.prefetchedStats = null
        this.loadFromServer(context, config, callbacks)
        return
      }
      stats.loading.first = stats.loading.end = performance.now()
      stats.loaded = stats.total = text.length
      callbacks.onSuccess({ url: context.url, data: this.transform(text) }, stats, context, null)
    })
  }

  private loadFromServer(
    context: PlaylistLoaderContext,
    config: LoaderConfiguration,
    callbacks: LoaderCallbacks<PlaylistLoaderContext>,
  ): void {
    this.loader.load(context, config, {
      ...callbacks,
      onSuccess: (response, stats, _loadedContext, networkDetails) => {
        if (typeof response.data === 'string') {
          response.data = this.transform(response.data)
        }
        callbacks.onSuccess(response, stats, context, networkDetails)
      },
      onError: (error, _loadedContext, networkDetails, stats) => {
        callbacks.onError(error, context, networkDetails, stats)
      },
      onTimeout: (stats, _loadedContext, networkDetails) => {
        callbacks.onTimeout(stats, context, networkDetails)
      },
      onAbort:
        callbacks.onAbort &&
        ((stats, _loadedContext, networkDetails) => {
          callbacks.onAbort?.(stats, context, networkDetails)
        }),
      onProgress: undefined,
    })
  }

  getCacheAge = (): number | null => this.loader.getCacheAge?.() ?? null

  getResponseHeader = (name: string): string | null => this.loader.getResponseHeader?.(name) ?? null

  abort(): void {
    this.isAborted = true
    this.loader.abort()
  }

  destroy(): void {
    this.isAborted = true
    this.loader.destroy()
  }
}

/** The playlist loader of a recording: the target duration of a playlist is shortened. */
export class GrowingPlaylistLoader extends PrefetchedPlaylistLoader {
  protected override transform(playlist: string): string {
    return shortenGrowingPlaylistReload(playlist)
  }
}
