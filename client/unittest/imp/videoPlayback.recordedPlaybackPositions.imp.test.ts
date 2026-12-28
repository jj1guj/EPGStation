import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  dismissPlaybackPosition,
  readLatestPlaybackPosition,
  readResumeSeconds,
  savePlaybackPosition,
  subscribePlaybackPositions,
} from '@/features/video/playback/recordedPlaybackPositions'

const KEY = 'RecordedPlaybackPositions'

const save = (
  videoFileId: number,
  position: number,
  { duration = 1800, isInProgressRecording = false } = {},
) => {
  savePlaybackPosition({
    videoFileId,
    recordedId: videoFileId + 100,
    path: `/recorded/watch?videoId=${videoFileId}`,
    position,
    duration,
    isInProgressRecording,
  })
}

describe('recorded playback positions', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('[AC 7.4] resumes 3 seconds before the saved position', () => {
    expect(readResumeSeconds(1)).toBeNull()
    save(1, 600.7)
    save(2, 90)
    expect(readResumeSeconds(1)).toBe(597)
    expect(readResumeSeconds(2)).toBe(87)
  })

  it('[AC 7.3] forgets the position at the start and at the end', () => {
    save(1, 600)
    save(1, 29.9)
    expect(readResumeSeconds(1)).toBeNull()
    save(1, 1740)
    expect(readResumeSeconds(1)).toBe(1737)
    save(1, 1740.1)
    expect(readResumeSeconds(1)).toBeNull()
  })

  it.each([
    ['is still being recorded', { isInProgressRecording: true }],
    ['has no known length', { duration: 0 }],
  ])('[AC 7.3] keeps the position near the end when the recording %s', (_name, options) => {
    save(1, 1790, options)
    expect(readResumeSeconds(1)).toBe(1787)
  })

  it('[AC 7.3] keeps the 200 newest', () => {
    for (let id = 1; id <= 201; id += 1) {
      save(id, 100)
    }
    expect(readResumeSeconds(1)).toBeNull()
    expect(readResumeSeconds(2)).toBe(97)
    expect(readResumeSeconds(201)).toBe(97)
  })

  it('[AC 7.6] treats broken entries as absent', () => {
    localStorage.setItem(KEY, '{')
    expect(readLatestPlaybackPosition()).toBeNull()
    localStorage.setItem(KEY, '{}')
    expect(readLatestPlaybackPosition()).toBeNull()
    save(1, 100)
    const [valid] = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Record<string, unknown>[]
    const broken = [
      null,
      { ...valid, videoFileId: '1' },
      { ...valid, recordedId: 'x' },
      { ...valid, position: null },
      { ...valid, duration: null },
      { ...valid, updatedAt: null },
      { ...valid, path: 1 },
      { ...valid, path: 'https://example.invalid/' },
      { ...valid, isDismissed: 0 },
    ]
    localStorage.setItem(KEY, JSON.stringify([...broken, { ...valid, videoFileId: 5 }]))
    expect(readLatestPlaybackPosition()?.videoFileId).toBe(5)
  })

  it('[AC 7.6] works without storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const listener = vi.fn()
    const unsubscribe = subscribePlaybackPositions(listener)
    save(1, 100)
    expect(readResumeSeconds(1)).toBeNull()
    expect(listener).not.toHaveBeenCalled()
    unsubscribe()
  })

  it('offers the newest until it is dismissed, and again once it is played', () => {
    save(1, 100)
    save(2, 200)
    const latest = readLatestPlaybackPosition()
    expect(latest).toMatchObject({ videoFileId: 2, recordedId: 102, position: 200, duration: 1800 })
    expect(readLatestPlaybackPosition()).toBe(latest)
    dismissPlaybackPosition(2)
    expect(readLatestPlaybackPosition()).toBeNull()
    expect(readResumeSeconds(2)).toBe(197)
    save(2, 210)
    expect(readLatestPlaybackPosition()?.position).toBe(210)
  })

  it('tells about changes made here and in another tab', () => {
    const listener = vi.fn()
    const unsubscribe = subscribePlaybackPositions(listener)
    save(1, 100)
    window.dispatchEvent(new StorageEvent('storage'))
    expect(listener).toHaveBeenCalledTimes(2)
    save(9, 10)
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
    save(1, 200)
    expect(listener).toHaveBeenCalledTimes(2)
  })
})
