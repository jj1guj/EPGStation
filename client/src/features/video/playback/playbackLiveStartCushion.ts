import Hls from 'hls.js'

/** Seconds a live playlist has to reach before the video starts (requirements.md 3.20). */
export const LIVE_START_CUSHION_SECONDS = 6
/** The video starts after this long even when the playlist does not reach the cushion. */
export const LIVE_START_CUSHION_TIMEOUT_MS = 20_000

/** The members of an hls.js player the end of the playlist is read from. */
export interface LiveStartCushionSource {
  readonly latestLevelDetails: { readonly edge: number } | null
  on(event: typeof Hls.Events.LEVEL_LOADED, listener: () => void): void
  off(event: typeof Hls.Events.LEVEL_LOADED, listener: () => void): void
}

/**
 * Calls `onReady` once the end of the live playlist reaches {@link LIVE_START_CUSHION_SECONDS}, or
 * after {@link LIVE_START_CUSHION_TIMEOUT_MS}. A stream that has just started holds one fragment,
 * and playing right behind the newest one stops whenever a fragment comes a little late; hls.js
 * goes on loading meanwhile. Returns a function that stops the wait.
 */
export function whenLiveStartCushioned(
  hls: LiveStartCushionSource,
  onReady: () => void,
): () => void {
  const isCushioned = () => (hls.latestLevelDetails?.edge ?? 0) >= LIVE_START_CUSHION_SECONDS
  if (isCushioned()) {
    onReady()
    return () => undefined
  }
  const check = () => {
    if (isCushioned()) {
      stop()
      onReady()
    }
  }
  const timerId = setTimeout(() => {
    stop()
    onReady()
  }, LIVE_START_CUSHION_TIMEOUT_MS)
  function stop() {
    hls.off(Hls.Events.LEVEL_LOADED, check)
    clearTimeout(timerId)
  }
  hls.on(Hls.Events.LEVEL_LOADED, check)

  return stop
}
