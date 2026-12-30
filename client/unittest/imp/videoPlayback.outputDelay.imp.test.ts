import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  OUTPUT_DELAY_SECONDS,
  readOutputDelay,
  saveOutputDelay,
  subscribeOutputDelay,
} from '@/features/video/playback/playbackOutputDelay'

const KEY = 'CompanionAudioOutputDelay'

describe('[AC 6.13] audio delay', () => {
  afterEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('offers no delay and 0.1 to 0.4 seconds', () => {
    expect(OUTPUT_DELAY_SECONDS).toEqual([0, 0.1, 0.2, 0.3, 0.4])
  })

  it('keeps the chosen delay in localStorage', () => {
    saveOutputDelay(0.2)

    expect(localStorage.getItem(KEY)).toBe('0.2')
    expect(readOutputDelay()).toBe(0.2)
  })

  it.each([['0.25'], ['abc'], ['-0.1'], [null]])('reads %s as no delay', (stored) => {
    if (stored !== null) {
      localStorage.setItem(KEY, stored)
    }

    expect(readOutputDelay()).toBe(0)
  })

  it('reads no delay when localStorage cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })

    expect(readOutputDelay()).toBe(0)
  })

  it('tells the listeners about a change until they stop listening', () => {
    const listener = vi.fn()
    const stop = subscribeOutputDelay(listener)
    saveOutputDelay(0.3)
    stop()
    saveOutputDelay(0.1)

    expect(listener).toHaveBeenCalledTimes(1)
  })
})
