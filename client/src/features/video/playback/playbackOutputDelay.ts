/**
 * The delay of the sound output (requirements.md 6.13): Bluetooth headphones sound it 0.1 to 0.3
 * seconds late, and iOS delays the picture of a muted `<video>` by nothing, so the video is held
 * back by the chosen seconds.
 */
export const OUTPUT_DELAY_SECONDS = [0, 0.1, 0.2, 0.3, 0.4] as const

const STORAGE_KEY = 'CompanionAudioOutputDelay'
const listeners = new Set<() => void>()

export function readOutputDelay(): number {
  try {
    const seconds = Number(localStorage.getItem(STORAGE_KEY))

    return (OUTPUT_DELAY_SECONDS as readonly number[]).includes(seconds) ? seconds : 0
  } catch {
    return 0
  }
}

export function saveOutputDelay(seconds: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(seconds))
  } catch {
    // Kept for this page only.
  }
  listeners.forEach((listener) => {
    listener()
  })
}

/** Calls `listener` on every change; returns the function that stops it. */
export function subscribeOutputDelay(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

/** `なし`, `0.1秒`, …: the names of the delays in the settings menu. */
export function outputDelayName(seconds: number): string {
  return seconds === 0 ? 'なし' : `${seconds}秒`
}
