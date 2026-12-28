import { useEffect } from 'react'

const GESTURES = ['pointerup', 'keyup'] as const

/**
 * Keeps the screen on (requirements.md 6.12). iOS does so by itself only for a video with sound, and
 * the video is muted while an audio element carries the sound.
 */
export function usePlaybackWakeLock(enabled: boolean): void {
  useEffect(() => {
    // Missing outside of secure contexts.
    const wakeLock = (navigator as Partial<Navigator>).wakeLock
    if (!enabled || wakeLock === undefined) {
      return
    }
    let sentinel: WakeLockSentinel | null = null
    let isRequested = false
    let isDisposed = false

    // The browser releases the lock whenever the page is hidden, and WebKit refuses the first one
    // without a user gesture.
    const acquire = async () => {
      if (isRequested || document.hidden || sentinel?.released === false) {
        return
      }
      isRequested = true
      try {
        const next = await wakeLock.request('screen')
        if (isDisposed) {
          void next.release()
          return
        }
        sentinel = next
      } catch {
        // Tried again on the next gesture.
      } finally {
        isRequested = false
      }
    }
    const handleEvent = () => void acquire()

    handleEvent()
    document.addEventListener('visibilitychange', handleEvent)
    GESTURES.forEach((type) => document.addEventListener(type, handleEvent))

    return () => {
      isDisposed = true
      document.removeEventListener('visibilitychange', handleEvent)
      GESTURES.forEach((type) => document.removeEventListener(type, handleEvent))
      void sentinel?.release()
    }
  }, [enabled])
}
