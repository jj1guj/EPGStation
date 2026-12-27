import { describe, expect, it, vi } from 'vitest'
import { createFetchRecordedApiRepository } from '@/features/recorded/recordedApi'
import {
  buildRecordedDirectoryPath,
  buildRecordedListRequest,
  buildRecordedListRequestUrl,
  buildRecordedOrderSearch,
} from '@/features/recorded/recordedRequests'
import { DefaultSettingsFactory } from '@/shared/settings/defaultSettings'

const settings = new DefaultSettingsFactory().create()

function repositoryReturning(body: unknown, status = 200) {
  const fetcher = vi.fn(async () => new Response(JSON.stringify(body), { status }))
  return { fetcher, repository: createFetchRecordedApiRepository({ fetcher, basePath: '/api' }) }
}

describe('recorded directories', () => {
  it('reads the directory list and skips malformed items', async () => {
    const { fetcher, repository } = repositoryReturning({
      directories: [
        { directory: 'a', cnt: 2, latestStartAt: 10, thumbnailId: 3 },
        { directory: 'b', cnt: 1, latestStartAt: 5 },
        { directory: 1, cnt: 1, latestStartAt: 5 },
        { directory: 'c', latestStartAt: 5 },
        { directory: 'd', cnt: 1 },
        null,
      ],
    })

    await expect(repository.fetchRecordedDirectories()).resolves.toStrictEqual({
      ok: true,
      value: [
        { directory: 'a', count: 2, latestStartAt: 10, thumbnailId: 3 },
        { directory: 'b', count: 1, latestStartAt: 5, thumbnailId: undefined },
      ],
    })
    expect(fetcher).toHaveBeenCalledWith('/api/recorded/directories')
  })

  it.each([
    [{}, 200],
    [null, 200],
    [{ directories: [] }, 500],
  ])('fails for the response %j with status %d', async (body, status) => {
    await expect(
      repositoryReturning(body, status).repository.fetchRecordedDirectories(),
    ).resolves.toStrictEqual({
      ok: false,
      error: 'recorded-directories-failed',
      message: '再生リストの取得に失敗',
    })
  })

  it('sends directory and isReverse only when the route has them', () => {
    const search = '?directory=a%2Fb%20%26%20c&isReverse=true'
    expect(buildRecordedListRequest({ settings, search })).toMatchObject({
      directory: 'a/b & c',
      isReverse: true,
    })
    const url = new URL(buildRecordedListRequestUrl({ settings, search }), 'http://localhost/')
    expect(url.searchParams.get('directory')).toBe('a/b & c')
    expect(url.searchParams.get('isReverse')).toBe('true')

    const plain = buildRecordedListRequest({ settings, search: '?directory=&isReverse=false' })
    expect(plain).not.toHaveProperty('directory')
    expect(plain).not.toHaveProperty('isReverse')
  })

  it('builds the playlist path and the search of the other order', () => {
    expect(buildRecordedDirectoryPath('a/b & c')).toBe(
      '/recorded?directory=a%2Fb+%26+c&isReverse=true',
    )
    expect(buildRecordedOrderSearch('?directory=a&isReverse=true&page=3&timestamp=1')).toBe(
      '?directory=a',
    )
    expect(buildRecordedOrderSearch('?directory=a&page=3')).toBe('?directory=a&isReverse=true')
  })
})
