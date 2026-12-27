import Hls, { type ErrorData } from 'hls.js'

const CHECK_INTERVAL_MS = 1000
const STUCK_MS = 3000
const MIN_BUFFER_AHEAD_SECONDS = 1
const NUDGE_SECONDS = 0.1
const RECOVERY_INTERVAL_MS = 5000
const MAX_FRAGMENT_ERRORS = 3

interface BufferPosition {
  /** Seconds of data that can be played from the current position. */
  ahead: number
  /** Where data continues after a gap, or null. */
  nextStart: number | null
}

function resolveBufferPosition({ buffered, currentTime }: HTMLVideoElement): BufferPosition {
  let ahead = 0
  for (let index = 0; index < buffered.length; index += 1) {
    const start = buffered.start(index)
    if (start > currentTime + NUDGE_SECONDS) {
      return { ahead, nextStart: start }
    }
    ahead = Math.max(ahead, buffered.end(index) - currentTime)
  }

  return { ahead, nextStart: null }
}

/**
 * Restarts playback that stays frozen (requirements.md 10c). hls.js itself only moves over small
 * holes: it does nothing when the data continues without a hole, and stops at a fatal error.
 */
export function attachHlsRecovery(hls: Hls, video: HTMLVideoElement): () => void {
  let position = video.currentTime
  let stuckSince: number | null = null
  let hasNudged = false
  let pendingRestart: 'media' | 'network' | null = null
  let lastRestartAt = -Infinity
  let failing: { sn: number | string; count: number; reported: Set<string> } | null = null
  let unusable: { start: number; end: number } | null = null

  const warn = (message: string) => {
    const edge = hls.latestLevelDetails?.edge
    const toEdge = edge === undefined ? 'unknown' : (edge - video.currentTime).toFixed(1)
    console.warn(
      `hls: ${message} at ${video.currentTime.toFixed(1)}s, ` +
        `buffered ${resolveBufferPosition(video).ahead.toFixed(1)}s, playlist ${toEdge}s ahead`,
    )
  }

  const restart = (kind: 'media' | 'network') => {
    pendingRestart = null
    lastRestartAt = performance.now()
    stuckSince = null
    hasNudged = false
    warn(`restarting after a ${kind} problem`)
    if (kind === 'network') {
      hls.startLoad()
      return
    }
    const wasPlaying = !video.paused
    hls.recoverMediaError()
    if (wasPlaying) {
      // Attaching the media again pauses the element.
      void video.play().catch((error: unknown) => {
        console.warn('video.play() failed', error)
      })
    }
  }

  const moveTo = (time: number) => {
    warn(`moving to ${time.toFixed(1)}s`)
    video.currentTime = time
    position = time
    hasNudged = true
  }

  /** Loading is stopped here: play what is left, then continue behind the unusable fragment. */
  const passUnusable = ({ start, end }: { start: number; end: number }) => {
    if (video.currentTime < end && resolveBufferPosition(video).ahead >= MIN_BUFFER_AHEAD_SECONDS) {
      return
    }
    unusable = null
    failing = null
    stuckSince = null
    if (video.currentTime >= start - MIN_BUFFER_AHEAD_SECONDS && video.currentTime < end) {
      moveTo(end + NUDGE_SECONDS)
    }
    hls.startLoad(video.currentTime)
  }

  const check = () => {
    const now = performance.now()
    if (unusable !== null) {
      passUnusable(unusable)
      return
    }
    if (pendingRestart !== null) {
      if (now - lastRestartAt >= RECOVERY_INTERVAL_MS) {
        restart(pendingRestart)
      }
      return
    }
    const hasAdvanced = Math.abs(video.currentTime - position) > 0.01
    position = video.currentTime
    if (hasAdvanced) {
      hasNudged = false
    }
    if (hasAdvanced || video.paused || video.seeking || video.ended || document.hidden) {
      stuckSince = null
      return
    }
    const { ahead, nextStart } = resolveBufferPosition(video)
    const hasData = ahead >= MIN_BUFFER_AHEAD_SECONDS
    if (!hasData && nextStart === null) {
      stuckSince = null
      return
    }
    stuckSince ??= now
    if (now - stuckSince < STUCK_MS) {
      return
    }
    stuckSince = now
    if (hasNudged) {
      pendingRestart = 'media'
    } else {
      moveTo(hasData || nextStart === null ? position + NUDGE_SECONDS : nextStart + NUDGE_SECONDS)
    }
  }

  const handleError = (_event: string, data: ErrorData) => {
    const { frag } = data
    if (frag !== undefined) {
      if (failing?.sn !== frag.sn) {
        failing = { sn: frag.sn, count: 0, reported: new Set() }
      }
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        failing.count += 1
      }
      if (unusable === null && (data.fatal || failing.count >= MAX_FRAGMENT_ERRORS)) {
        warn(`giving up on fragment ${String(frag.sn)}`)
        unusable = { start: frag.start, end: frag.end }
        hls.stopLoad()
      }
      if (failing.reported.has(data.details)) {
        return
      }
      failing.reported.add(data.details)
    }
    warn(`${data.fatal ? 'fatal ' : ''}${data.details}`)
    if (data.fatal && frag === undefined) {
      pendingRestart = data.type === Hls.ErrorTypes.NETWORK_ERROR ? 'network' : 'media'
    }
  }

  hls.on(Hls.Events.ERROR, handleError)
  const timerId = setInterval(check, CHECK_INTERVAL_MS)

  return () => {
    clearInterval(timerId)
    hls.off(Hls.Events.ERROR, handleError)
  }
}
