const VIDEO_CODEC = /\b(?:avc|hvc|hev|vp0|vp8|vp9|av01|mp4v)/

/** The variant of a master playlist that has no picture, or null. */
export function findAudioOnlyPlaylist(playlist: string, playlistUrl: string): string | null {
  const lines = playlist.split(/\r?\n/)
  const index = lines.findIndex((line) => {
    if (!line.startsWith('#EXT-X-STREAM-INF:') || line.includes('RESOLUTION=')) {
      return false
    }
    const codecs = /CODECS="([^"]*)"/.exec(line)?.[1]

    return codecs !== undefined && !VIDEO_CODEC.test(codecs)
  })
  const uri = index < 0 ? undefined : lines.slice(index + 1).find((line) => /^[^#\s]/.test(line))
  if (uri === undefined) {
    return null
  }

  return /^(?:\/|[a-z][a-z\d+.-]*:)/i.test(uri)
    ? uri
    : `${playlistUrl.slice(0, playlistUrl.lastIndexOf('/') + 1)}${uri}`
}
