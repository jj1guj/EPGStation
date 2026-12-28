import Hls from 'hls.js'

const BANDWIDTH_KEY = 'HlsBandwidthEstimate'
/** Enough to start at a medium quality while nothing is known. */
const DEFAULT_BANDWIDTH = 5_000_000

/** The speed (bit/s) measured by the last HLS playback. */
export function readHlsBandwidth(): number {
  try {
    const saved = Number(localStorage.getItem(BANDWIDTH_KEY))

    return Number.isFinite(saved) && saved > 0 ? saved : DEFAULT_BANDWIDTH
  } catch {
    return DEFAULT_BANDWIDTH
  }
}

export function saveHlsBandwidth(bandwidth: number): void {
  if (!Number.isFinite(bandwidth) || bandwidth <= 0) {
    return
  }
  try {
    localStorage.setItem(BANDWIDTH_KEY, String(Math.round(bandwidth)))
  } catch {
    // Measured again by the next playback.
  }
}

/** Keeps the measured speed, and makes sure that playback starts on a slow connection. */
export function attachHlsBandwidth(hls: Hls): void {
  let hasLoaded = false
  hls.on(Hls.Events.FRAG_BUFFERED, () => {
    hasLoaded = true
    saveHlsBandwidth(hls.bandwidthEstimate)
  })
  hls.on(Hls.Events.FRAG_LOAD_EMERGENCY_ABORTED, () => {
    // Until a fragment is loaded, hls.js may choose the quality it has just given up on again.
    if (!hasLoaded && hls.autoLevelEnabled && hls.levels.length > 1) {
      hls.bandwidthEstimate = hls.levels[0].bitrate
      hls.nextLoadLevel = 0
      hls.nextAutoLevel = 0
    }
  })
}
