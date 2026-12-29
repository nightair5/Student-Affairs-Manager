import { useState } from 'react'
import { previewReplyDeadline, replyWindow } from '../recognition/replyDeadline'
import type { DraftItem, ExtractionDraft } from '../types'

interface Props {
  item: DraftItem
  draft: ExtractionDraft
  onApply: (itemId: string, releasedAt: string) => void
}

export function ReplyDeadlineEditor({ item, draft, onApply }: Props) {
  const [releasedAt, setReleasedAt] = useState('')
  const window = replyWindow(draft, item.id)
  if (!window) return null
  const due = releasedAt && previewReplyDeadline(releasedAt, window.hours, window.timezone)
  return <details className="review-event-time reply-deadline-editor">
    <summary>按发布时间试算回复截止</summary>
    <p>结果发布后 {window.hours} 小时内需要{item.suggestion.title}。还没收到结果时，可以先保留草稿。</p>
    <label>实际发布时间（{window.timezone === 'Asia/Shanghai' ? '北京时间' : window.timezone}）
      <input type="datetime-local" value={releasedAt} onChange={event => setReleasedAt(event.target.value)} />
    </label>
    {releasedAt && !due && <p className="inline-error" role="alert">无法确定这个时刻，请核对后重填，或直接编辑任务截止时间。</p>}
    {due && <p role="status">建议截止 <strong>{due.replace('T', ' ')}</strong></p>}
    <small>采用后保存到草稿。发布时间仅供核对，确认任务时只加入截止时间。</small>
    <button className="secondary-button" type="button" disabled={!due}
      onClick={() => onApply(item.id, releasedAt)}>采用建议截止时间</button>
  </details>
}
