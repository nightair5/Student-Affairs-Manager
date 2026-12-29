import type { ExtractionDraft } from '../types'
import { instantToWallClock, isValidTimeZone, parseBusinessDateTime } from '../lib/timeSemantics'
import { clockConflict } from './timingNotes'
import { extractLocalTimes } from './localTime'
import { isDeadline, tasksOf } from './reviewSelection'

/** A local preview only. Recompute from the original quote and the original
 * recognition reference, never from the browser date or a prior review. */
export function previewTentativeTime(draft: ExtractionDraft, sourceText: string, pointId: string) {
  const result = draft.recognitionResult
  if (result?.modelName !== 'local-rules' || !sourceText || !['待确认', '部分确认'].includes(draft.status)
    || draft.workflowStatus && !['needs_review', 'partially_confirmed'].includes(draft.workflowStatus)) return
  const points = result.timePoints.filter(p => p.tempId === pointId)
  const point = points[0]
  if (points.length !== 1 || point.precision !== 'vague' || !point.needsConfirmation || point.selected !== false
    || point.normalizedValue !== null || !point.confidence || !isValidTimeZone(point.timezone)) return
  const { timezone, rawText } = point
  const refs = result.evidence.filter(ref => point.evidenceIds.includes(ref.id) && ref.quote.includes(rawText)
    && result.ambiguities.some(note => note.field === '暂定时间' && note.evidenceIds.includes(ref.id)))
  if (refs.length !== 1) return
  const { id, quote, quotedText } = refs[0]
  if (quotedText && quotedText !== quote || !sourceText.includes(quote) || sourceText.indexOf(quote) !== sourceText.lastIndexOf(quote)) return
  const reference = new Date(result.createdAt)
  if (Number.isNaN(reference.getTime())) return
  const times = extractLocalTimes(quote, reference, timezone).filter(time => time.normalizedValue)
  const range = times.length === 2 && times[1].isRangeEnd
  if (times.length !== 1 && !range || !times[0].hasDate || !/月|[/-]/u.test(times[0].rawText)) return
  const stamp = times[range && (point.type === 'event_end' || isDeadline(point)) ? 1 : 0]
  const normalizedValue = stamp.normalizedValue
  if (!stamp.hasClock || !/[时点:：]/u.test(stamp.rawText) || stamp.precision !== 'exact' || !normalizedValue || normalizedValue.slice(16, 19) !== ':00'
    || /^\s*(?:左右|前后|上下|之后|以后|后|[:：]\d)/u.test(quote.slice(stamp.end))
    || stamp.rawText + (quote.slice(stamp.end).match(/^\s*(?:之前|前)/u)?.[0] ?? '') !== rawText) return
  const value = normalizedValue.slice(0, 16)
  const time = parseBusinessDateTime(value, timezone)
  if (!time || time.getTime() !== Date.parse(normalizedValue) || [-120, -60, -30, 30, 60, 120].some(delta =>
    instantToWallClock(new Date(time.getTime() + delta * 60_000), timezone).toISOString().slice(0, 16) === value)) return
  const preview = { pointId, timezone, rawText, quote, normalizedValue, value }
  const events = result.events.filter(e => e.startTimePointTempId === pointId || e.endTimePointTempId === pointId)
  const tasks = tasksOf(result).filter(task => task.timePointTempIds.includes(pointId))
  if (clockConflict(quote, timezone, !!events.length, range)) return
  if (events.length === 1 && !tasks.length && !point.relatedTaskTempIds.length) {
    const event = events[0]
    const endpoint = point.type === 'event_start' ? 'start' : 'end'
    if (point.type !== 'event_start' && point.type !== 'event_end' || !event.evidenceIds.includes(id)
      || (endpoint === 'start' ? event.startTimePointTempId : event.endTimePointTempId) !== pointId) return
    if (range) {
      const otherId = endpoint === 'start' ? event.endTimePointTempId : event.startTimePointTempId
      const other = result.timePoints.find(p => p.tempId === otherId)
      const partner = times[endpoint === 'start' ? 1 : 0]
      if (!other || other.timezone !== timezone || (!other.normalizedValue && !other.evidenceIds.includes(id))) return
      if (other.normalizedValue && (other.needsConfirmation || !partner.normalizedValue
        || parseBusinessDateTime(other.normalizedValue, timezone)?.getTime() !== Date.parse(partner.normalizedValue))) return
    }
    return { ...preview, kind: 'event' as const, eventId: event.tempId, endpoint: endpoint as 'start' | 'end' }
  }
  if (events.length || tasks.length !== 1 || !isDeadline(point) || point.relatedTaskTempIds.length !== 1) return
  const task = tasks[0]
  const owners = draft.items.filter(item => item.suggestion.id === task.tempId)
  if (task.timePointTempIds.length !== 1 || point.relatedTaskTempIds[0] !== task.tempId || !task.evidenceIds.includes(id)
    || owners.length !== 1 || owners[0].status !== '待确认' || owners[0].suggestion.deadline) return
  return { ...preview, kind: 'task' as const, itemId: owners[0].id }
}
