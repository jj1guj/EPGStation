import type { RefObject } from 'react'
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import Hls from 'hls.js'
import { resolveHlsLevelChoice, type HlsLevelSource } from '../playbackHlsLevels'
import type { PlaybackQualityChoice } from '../playbackQuality'

const LEVEL_EVENTS = [
  Hls.Events.MANIFEST_PARSED,
  Hls.Events.LEVELS_UPDATED,
  Hls.Events.LEVEL_SWITCHING,
] as const

interface HlsEventTarget {
  on: (event: string, listener: () => void) => void
  off: (event: string, listener: () => void) => void
}

function readSnapshot(hls: HlsLevelSource | null): string {
  return hls === null
    ? ''
    : `${hls.levels.map(({ height }) => height).join(',')}|${String(hls.manualLevel)}`
}

/**
 * The qualities of a stream played by hls.js that carries several picture sizes, switched inside
 * hls.js instead of by reopening the stream (requirements.md 8.6). Null for any other stream.
 */
export function usePlaybackHlsLevels(
  hlsPlayerRef: RefObject<Hls | null>,
  mediaUrl: string | undefined,
): PlaybackQualityChoice | null {
  const [, setSelectCount] = useState(0)
  const readHls = useCallback(
    (): (HlsLevelSource & HlsEventTarget) | null =>
      mediaUrl === undefined
        ? null
        : (hlsPlayerRef.current as unknown as (HlsLevelSource & HlsEventTarget) | null),
    [hlsPlayerRef, mediaUrl],
  )
  const subscribe = useCallback(
    (onChange: () => void) => {
      const hls = readHls()
      if (hls === null) {
        return () => undefined
      }
      for (const event of LEVEL_EVENTS) {
        hls.on(event, onChange)
      }

      return () => {
        for (const event of LEVEL_EVENTS) {
          hls.off(event, onChange)
        }
      }
    },
    [readHls],
  )
  const snapshot = useSyncExternalStore(subscribe, () => readSnapshot(readHls()))

  return useMemo(() => {
    if (snapshot === '') {
      return null
    }
    const [heights = '', manualLevel = '-1'] = snapshot.split('|')
    const choice = resolveHlsLevelChoice(
      heights.split(',').map((height) => ({ height: Number(height) })),
      Number(manualLevel),
    )
    if (choice === null) {
      return null
    }

    return {
      names: choice.names,
      current: choice.current,
      onSelect: (index: number) => {
        const hls = readHls()
        if (hls !== null) {
          const level = choice.levelIndexes[index] ?? -1
          if (level < 0) {
            hls.nextLevel = -1
          } else {
            hls.currentLevel = level
          }
          setSelectCount((count) => count + 1)
        }
      },
    }
  }, [readHls, snapshot])
}
