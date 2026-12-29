/** The members of an hls.js player its qualities are read from and fixed through. */
export interface HlsLevelSource {
  readonly levels: readonly { height: number }[]
  /** The fixed level, or -1 while hls.js chooses by the connection speed. */
  readonly manualLevel: number
  /** Chooses by the connection speed from the next fragment on, when given -1. */
  nextLevel: number
  /** Fixes a level at once: what is loaded is dropped and loaded again from the position. */
  currentLevel: number
}

export interface HlsLevelChoice {
  /** `自動`, then each picture height, highest first. */
  names: string[]
  current: number
  /** The hls.js level of each name (-1 for `自動`). */
  levelIndexes: number[]
}

/**
 * The quality list of a stream that carries several picture sizes (requirements.md 8.6), or null
 * when it carries one. The audio-only variant has no picture and is left out.
 */
export function resolveHlsLevelChoice(
  levels: readonly { height: number }[],
  manualLevel: number,
): HlsLevelChoice | null {
  const byHeight = new Map<number, number>()
  levels.forEach(({ height }, index) => {
    if (height > 0 && !byHeight.has(height)) {
      byHeight.set(height, index)
    }
  })
  if (byHeight.size < 2) {
    return null
  }
  const heights = [...byHeight.keys()].sort((a, b) => b - a)
  const levelIndexes = [-1, ...heights.map((height) => byHeight.get(height) as number)]
  const manualHeight = levels[manualLevel]?.height
  const current = manualLevel < 0 ? 0 : Math.max(0, heights.indexOf(manualHeight ?? -1) + 1)

  return { names: ['自動', ...heights.map((height) => `${height}p`)], current, levelIndexes }
}
