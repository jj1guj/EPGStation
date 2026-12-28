import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RecordedThumbnail } from '@/features/recorded/components/RecordedListItemView'
import type { RecordedListItem } from '@/features/recorded/recordedApi'
import { savePlaybackPosition } from '@/features/video/playback/recordedPlaybackPositions'

const item: RecordedListItem = {
  id: 7,
  name: 'Item',
  // A 30 minute program.
  startAt: 1_700_000_000_000,
  endAt: 1_700_001_800_000,
  thumbnails: [3],
}

function save(videoFileId: number, position: number, duration: number, recordedId = 7) {
  savePlaybackPosition({
    videoFileId,
    recordedId,
    position,
    duration,
    path: `/recorded/watch?videoId=${videoFileId}&recordedId=${recordedId}`,
    isInProgressRecording: false,
  })
}

const bar = () => screen.queryByRole('progressbar', { name: '視聴済み' })

describe('[frontend-recorded 1.5] watch progress on the thumbnail', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('is not shown for a recording that was not watched', () => {
    save(1, 600, 1800, 8)
    render(<RecordedThumbnail item={item} label="Item" />)
    expect(bar()).not.toBeInTheDocument()
    expect(screen.getByTestId('recorded-thumbnail')).toBeInTheDocument()
  })

  it('shows how far the recording was watched', () => {
    save(1, 450, 1800)
    render(<RecordedThumbnail item={item} label="Item" />)
    expect(bar()).toHaveAttribute('aria-valuenow', '25')
    expect(bar()?.firstElementChild).toHaveStyle({ width: '25%' })
    expect(screen.getByTestId('recorded-thumbnail')).toBeInTheDocument()
  })

  it('uses the file watched last, and the program length while the length is unknown', () => {
    save(1, 450, 1800)
    save(2, 900, 0)
    render(<RecordedThumbnail item={item} label="Item" />)
    expect(bar()).toHaveAttribute('aria-valuenow', '50')
  })

  it('keeps a short progress visible', () => {
    save(1, 40, 36000)
    render(<RecordedThumbnail item={item} label="Item" />)
    expect(bar()).toHaveAttribute('aria-valuenow', '0')
    expect(bar()?.firstElementChild).toHaveStyle({ width: '2%' })
  })

  it('follows a save and the end of the recording', () => {
    render(<RecordedThumbnail item={item} label="Item" />)
    expect(bar()).not.toBeInTheDocument()
    act(() => {
      save(1, 900, 1800)
    })
    expect(bar()).toHaveAttribute('aria-valuenow', '50')
    act(() => {
      save(1, 1790, 1800)
    })
    expect(bar()).not.toBeInTheDocument()
  })

  it('follows a change made in another tab', () => {
    render(<RecordedThumbnail item={item} label="Item" />)
    save(1, 900, 1800)
    act(() => {
      window.dispatchEvent(new StorageEvent('storage'))
    })
    expect(bar()).toHaveAttribute('aria-valuenow', '50')
  })

  it('is drawn over the no-image fallback as well', () => {
    save(1, 900, 1800)
    render(<RecordedThumbnail item={item} label="Item" />)
    fireEvent.error(screen.getByTestId('recorded-thumbnail'))
    expect(screen.getByTestId('recorded-no-image')).toBeInTheDocument()
    expect(bar()).toBeInTheDocument()
  })

  it('is not shown without a recording to match', () => {
    save(1, 900, 1800)
    render(<RecordedThumbnail item={{ thumbnails: [3] }} label="Item" />)
    expect(bar()).not.toBeInTheDocument()
  })
})
