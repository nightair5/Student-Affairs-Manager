import { instantToWallClock, isDateOnly, isValidTimeZone, parseBusinessDateTime } from '../lib/timeSemantics'
import type { ExtractionDraft, RecognitionFeedbackRecord } from '../types'
import { isPendingPublication, releaseHours } from './externalTiming'
import { updateReviewItem } from './reviewEdits'
import { isDeadline, reviewTaskTimePoints, tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

// Suggest an elapsed-hour interval only when both roles point to the same
// pending reply. A previously edited deadline always wins.
export function replyWindow(draft: ExtractionDraft, itemId: string) {
  const result = draft.recognitionResult
  const item = draft.items.find(entry => entry.id === itemId)
  if (result?.modelName !== 'local-rules' || !item || item.status !== '待确认' || item.suggestion.deadline
    || ['archived', 'failed', 'processing', 'confirmed'].includes(draft.workflowStatus ?? '')) return
  const task = tasksOf(result).find(t => t.tempId === item.suggestion.id)
  if (!task || !/^(?:回复|确认)$/u.test(task.actionVerb)) return
  const points = reviewTaskTimePoints(result, task.tempId)
  const releases = points.filter(p => p.type === 'result_announcement')
  const deadlines = points.filter(isDeadline)
  if (releases.length !== 1 || deadlines.length !== 1) return
  const release = releases[0], deadline = deadlines[0]
  if (release.precision !== 'vague' || deadline.precision !== 'relative' || !isPendingPublication(release.rawText)) return
  if (release.timezone !== deadline.timezone || !isValidTimeZone(release.timezone)
    || !release.evidenceIds.some(id => deadline.evidenceIds.includes(id))) return
  for (const point of [release, deadline]) {
    if (point.normalizedValue || !point.needsConfirmation || point.selected !== false
      || point.relatedTaskTempIds.length !== 1 || !task.timePointTempIds.includes(point.tempId)
      || !point.evidenceIds.some(id => result.evidence.some(e => e.id === id && e.quote.includes(point.rawText)))) return
  }
  const hours = releaseHours(deadline.rawText)
  if (!hours || !task.description.includes(deadline.rawText)) return
  return { release, deadline, hours, timezone: deadline.timezone }
}

export function previewReplyDeadline(releasedAt: string, hours: number, zone: string) {
  if (!Number.isInteger(hours) || hours <= 0 || hours > 999 || !isValidTimeZone(zone)
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(releasedAt) || !isDateOnly(releasedAt.slice(0, 10))
    || /^(?:1900-01-01|1970-01-01|9999-12-31)T/u.test(releasedAt)) return
  const release = parseBusinessDateTime(releasedAt, zone)
  if (!release) return
  const due = new Date(release.getTime() + hours * 3_600_000)
  const wall = (date: Date) => instantToWallClock(date, zone).toISOString().slice(0, 16)
  // During an autumn clock change a local time can represent two instants.
  // Never pick one for a student. Manual correction stays available.
  for (const date of [release, due]) {
    if (date.getUTCFullYear() > 9999) return
    const local = wall(date)
    if (parseBusinessDateTime(local, zone)?.getTime() !== date.getTime()) return
    if ([-120, -60, -30, 30, 60, 120].some(delta => wall(new Date(date.getTime() + delta * 60_000)) === local)) return
  }
  return wall(due)
}

export function applyReplyDeadline(
  draft: ExtractionDraft, itemId: string, releasedAt: string, now = new Date().toISOString(),
): { draft: ExtractionDraft; error: string; feedback?: RecognitionFeedbackRecord } {
  const window = replyWindow(draft, itemId)
  if (!window) return { draft, error: '当前期限已有修改或依据不足，请直接核对任务截止时间。' }
  const deadline = previewReplyDeadline(releasedAt, window.hours, window.timezone)
  if (!deadline) return { draft, error: '发布时间无效或存在时区歧义，请手动核对截止时间。' }
  const updated = updateReviewItem(draft, itemId, { deadline }, undefined, now)
  const result = updated.recognitionResult
  const release = result?.timePoints.find(point => point.tempId === window.release.tempId)
  const due = result?.timePoints.find(point => point.tempId === window.deadline.tempId)
  if (!result || !release || result === draft.recognitionResult || due?.normalizedValue !== deadline) {
    return { draft, error: '本次试算未保存，请核对后重试。' }
  }
  // updateReviewItem cloned the graph. The trigger is draft context, not a calendar entry.
  release.normalizedValue = releasedAt
  release.precision = 'exact'
  release.needsConfirmation = false
  release.selected = false
  if (!isRecognitionResult(result)) return { draft, error: '无法保存发布时间，请手动核对截止时间。' }
  return {
    draft: updated, error: '',
    feedback: {
      id: 'feedback:reply:' + draft.id + ':' + itemId + ':' + now,
      draftId: draft.id, originalKind: 'reply:' + window.deadline.tempId,
      correctedKind: JSON.stringify({ releasedAt, hours: window.hours, deadline, timezone: window.timezone }),
      action: 'modified', createdAt: now,
    },
  }
}
