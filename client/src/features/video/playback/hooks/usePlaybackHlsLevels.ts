import type { RefObject } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import Hls from 'hls.js'
import { resolveHlsLevelChoice, type HlsLevelSource } from '../playbackHlsLevels'
import type { PlaybackQualityChoice } from '../playbackQuality'

const LEVEL_EVENTS = [
  Hls.Events.MANIFEST_PARSED,
  Hls.Events.LEVELS_UPDATED,
  Hls.Events.LEVEL_SWITCHING,
] as const

type HlsListener = (event: string, data?: { frag?: { level?: number } }) => void

interface HlsEventTarget {
  on: (event: string, listener: HlsListener) => void
  off: (event: string, listener: HlsListener) => void
}

/** Told about a fixed quality, whose switch drops what hls.js has loaded (requirements.md 8.6). */
export interface PlaybackHlsSwitchListener {
  /** The quality was chosen; the video is about to be reloaded. */
  onSwitch: () => void
  /** A fragment of the chosen quality began to play. */
  onSwitchPlaying: () => void
  /** While 自動, a fragment of another quality than the last began to play. */
  onAutoSwitchPlaying?: () => void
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
  /** Told about a fixed quality, so that the sound is matched to the picture again. */
  switchListener?: PlaybackHlsSwitchListener,
): PlaybackQualityChoice | null {
  const [, setSelectCount] = useState(0)
  const stopWaitingRef = useRef<(() => void) | null>(null)
  useEffect(
    () => () => {
      stopWaitingRef.current?.()
    },
    [mediaUrl],
  )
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
  useEffect(() => {
    const hls = readHls()
    const onAutoSwitchPlaying = switchListener?.onAutoSwitchPlaying
    if (hls === null || onAutoSwitchPlaying === undefined) {
      return
    }
    let lastLevel: number | undefined
    const onFragChanged: HlsListener = (_event, data) => {
      const level = data?.frag?.level
      if (level === undefined) {
        return
      }
      if (lastLevel !== undefined && level !== lastLevel && hls.manualLevel === -1) {
        onAutoSwitchPlaying()
      }
      lastLevel = level
    }
    hls.on(Hls.Events.FRAG_CHANGED, onFragChanged)

    return () => {
      hls.off(Hls.Events.FRAG_CHANGED, onFragChanged)
    }
  }, [readHls, switchListener])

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
          stopWaitingRef.current?.()
          if (level < 0) {
            hls.nextLevel = -1
          } else {
            hls.currentLevel = level
            if (switchListener !== undefined) {
              switchListener.onSwitch()
              const onFragChanged: HlsListener = (_event, data) => {
                if (data?.frag?.level === level) {
                  stopWaiting()
                  switchListener.onSwitchPlaying()
                }
              }
              const stopWaiting = () => {
                hls.off(Hls.Events.FRAG_CHANGED, onFragChanged)
                stopWaitingRef.current = null
              }
              hls.on(Hls.Events.FRAG_CHANGED, onFragChanged)
              stopWaitingRef.current = stopWaiting
            }
          }
          setSelectCount((count) => count + 1)
        }
      },
    }
  }, [readHls, snapshot, switchListener])
}
