import { useId, useState } from 'react'
import { type daySchedule, previewDaySchedule } from '../recognition/daySchedule'
import type { ExtractionDraft } from '../types'

interface Props {
  draft: ExtractionDraft
  sourceText: string
  schedule: NonNullable<ReturnType<typeof daySchedule>>
  confirming: boolean
  onApply: (yearMonth: string) => void
}

export function DayScheduleEditor({ draft, sourceText, schedule, confirming, onApply }: Props) {
  const [month, setMonth] = useState('')
  const hint = useId()
  const preview = month ? previewDaySchedule(draft, sourceText, month) : undefined
  return <section className="review-event-time reply-deadline-editor day-schedule" aria-label="补充同一天的日期">
    <strong>为已选的 {schedule.items.length} 项补充年月</strong>
    <p id={hint}>按原文的 {schedule.day} 号补全时间，保留你改过的日期。</p>
    <label>日程所在年月（{schedule.timezone === 'Asia/Shanghai' ? '北京时间' : schedule.timezone}）
      <input type="month" placeholder="年-月，如 2027-01" value={month} disabled={confirming}
        aria-describedby={hint} aria-invalid={Boolean(preview?.error)} onChange={event => setMonth(event.target.value)} />
    </label>
    {preview?.error && <p className="inline-error" role="alert">{preview.error}</p>}
    {preview && !preview.error && <div role="status">
      <ul>{preview.items.map(item => <li key={item.itemId}>
        <span>{item.title}</span><strong>{item.deadline.replace('T', ' ')}</strong>
      </li>)}</ul>
      <small>采用后只更新草稿，确认后才加入任务中心。</small>
    </div>}
    <button type="button" className="secondary-button" disabled={confirming || !preview?.items.length || !!preview.error}
      onClick={() => onApply(month)}>采用这组日期</button>
  </section>
}
