import { formatPlaybackTime } from '../playbackControls'
import styles from '../PlaybackPage.module.css'

export function ResumeNotice({
  seconds,
  onStartOver,
}: {
  seconds: number
  onStartOver: () => void
}) {
  return (
    <div className={styles.resumeNotice} data-testid="playback-resume-notice" role="status">
      <span>{formatPlaybackTime(seconds)} から再生</span>
      <button type="button" onClick={onStartOver}>
        最初から再生
      </button>
    </div>
  )
}
