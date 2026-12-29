import { afterEach, describe, expect, it, vi } from 'vitest'
import { HlsLifecycleController } from '@/features/video/playback/playbackLifecycle'
import { flushMicrotasks } from './support/videoPlaybackFixtures'

describe('HLS readiness polling', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function create(fetchStreams: () => Promise<{ streamId: number; isEnabled: boolean }[]>) {
    return new HlsLifecycleController({
      repository: {
        start: vi.fn(async () => ({ streamId: 7 })),
        fetchStreams: vi.fn(fetchStreams),
        keep: vi.fn(async () => undefined),
        stop: vi.fn(async () => undefined),
      },
    })
  }

  it('asks every 200ms, so that a ready stream starts soon after the server reports it', async () => {
    vi.useFakeTimers()
    let isEnabled = false
    const controller = create(async () => [{ streamId: 7, isEnabled }])
    void controller.start()
    await flushMicrotasks()
    await vi.advanceTimersByTimeAsync(1000)
    expect(controller.snapshot().state).toBe('waiting')

    isEnabled = true
    await vi.advanceTimersByTimeAsync(200)
    expect(controller.snapshot().state).toBe('ready')
    await controller.stop()
  })

  it('does not send the next request before the last one has answered', async () => {
    vi.useFakeTimers()
    const answers: (() => void)[] = []
    const controller = create(
      () =>
        new Promise((resolve) => {
          answers.push(() => resolve([{ streamId: 7, isEnabled: false }]))
        }),
    )
    void controller.start()
    await flushMicrotasks()
    await vi.advanceTimersByTimeAsync(2000)
    expect(answers).toHaveLength(1)

    answers[0]()
    await vi.advanceTimersByTimeAsync(200)
    expect(answers).toHaveLength(2)
    await controller.stop()
  })
})
