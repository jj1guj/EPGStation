/**
 * Playlists read before hls.js asks for them (requirements.md 3.18). hls.js reads the master
 * playlist and only then the playlist of a quality; read here as soon as the stream is ready,
 * they are there by the time hls.js has been set up.
 */

/** Milliseconds a prefetched playlist is kept for hls.js. */
const KEEP_MS = 15000

interface Prefetched {
  text: Promise<string | null>
  timer: ReturnType<typeof setTimeout>
}

const prefetched = new Map<string, Prefetched>()

function absolute(url: string, base: string = document.baseURI): string {
  return new URL(url, base).href
}

async function read(
  url: string,
  fetcher: typeof fetch,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  try {
    const response = await fetcher(url, { signal })

    return response.ok ? await response.text() : null
  } catch {
    return null
  }
}

function keep(url: string, text: Promise<string | null>): void {
  const timer = setTimeout(() => {
    prefetched.delete(url)
  }, KEEP_MS)
  prefetched.set(url, { text, timer })
}

/** The URI of every quality (`#EXT-X-STREAM-INF`) of a master playlist. */
export function variantPlaylistUris(master: string): string[] {
  const lines = master.split(/\r?\n/)

  return lines.flatMap((line, index) => {
    if (!line.startsWith('#EXT-X-STREAM-INF:')) {
      return []
    }
    const uri = lines.slice(index + 1).find((next) => /^[^#\s]/.test(next))

    return uri === undefined ? [] : [uri]
  })
}

/**
 * Reads the master playlist, and once it is read, the playlist of every quality in it. Gives the
 * master playlist, or null when it could not be read. The same master playlist is read once.
 */
export function prefetchHlsPlaylists(
  playlistUrl: string,
  fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
  signal?: AbortSignal,
): Promise<string | null> {
  const masterUrl = absolute(playlistUrl)
  const known = prefetched.get(masterUrl)
  if (known !== undefined) {
    return known.text
  }
  const master = read(masterUrl, fetcher, signal)
  keep(masterUrl, master)
  void master.then((text) => {
    if (text === null) {
      return
    }
    for (const uri of variantPlaylistUris(text)) {
      const url = absolute(uri, masterUrl)
      if (!prefetched.has(url)) {
        keep(url, read(url, fetcher, signal))
      }
    }
  })

  return master
}

/** The prefetched playlist of `url`, handed over once, or undefined when there is none. */
export function takePrefetchedPlaylist(url: string): Promise<string | null> | undefined {
  const key = absolute(url)
  const entry = prefetched.get(key)
  if (entry === undefined) {
    return undefined
  }
  clearTimeout(entry.timer)
  prefetched.delete(key)

  return entry.text
}

/** Drops every prefetched playlist. */
export function clearPrefetchedPlaylists(): void {
  for (const entry of prefetched.values()) {
    clearTimeout(entry.timer)
  }
  prefetched.clear()
}
