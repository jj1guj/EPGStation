import Hls from 'hls.js'
import type {
  HlsConfig,
  Loader,
  LoaderCallbacks,
  LoaderConfiguration,
  LoaderContext,
  LoaderStats,
  PlaylistLoaderContext,
} from 'hls.js'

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

/** The playlist loader of a recording: hls.js's own, with the target duration shortened. */
export class GrowingPlaylistLoader implements Loader<PlaylistLoaderContext> {
  context: PlaylistLoaderContext | null = null
  private readonly loader: Loader<LoaderContext>

  constructor(config: HlsConfig) {
    this.loader = new Hls.DefaultConfig.loader(config)
  }

  get stats(): LoaderStats {
    return this.loader.stats
  }

  load(
    context: PlaylistLoaderContext,
    config: LoaderConfiguration,
    callbacks: LoaderCallbacks<PlaylistLoaderContext>,
  ): void {
    this.context = context
    this.loader.load(context, config, {
      ...callbacks,
      onSuccess: (response, stats, _loadedContext, networkDetails) => {
        if (typeof response.data === 'string') {
          response.data = shortenGrowingPlaylistReload(response.data)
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
    this.loader.abort()
  }

  destroy(): void {
    this.loader.destroy()
  }
}
