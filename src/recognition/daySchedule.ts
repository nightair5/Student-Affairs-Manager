import { instantToWallClock, isDateOnly, isValidTimeZone, parseBusinessDateTime } from '../lib/timeSemantics'
import type { DraftItem, ExtractionDraft, RecognitionFeedbackRecord } from '../types'
import { cloudDaySchedule } from './dayScheduleCloud'
import { extractLocalTimes } from './localTime'
import { updateReviewItem } from './reviewEdits'
import { isDeadline, tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'
import type { RecognitionResult } from './types'
import { dailyHeadingScope } from './uncertainFacts'

// The recognition run is historical. Display only the date questions still
// relevant to the pending rows, without mutating that record.
export function reviewTimeReasons(result: RecognitionResult, pending: RecognitionResult['timePoints']) {
  if (result.modelName === 'deepseek-v4-flash') {
    // The historical model may mention its own guessed month even though
    // the server discarded it. Do not show that guess as a proposed date.
    return result.quality.reviewReasons.flatMap(reason => {
      const day = /^“(\d{1,2}[日号])”未写月份，按参考时间归一为\d{4}-\d\d-\d\d，需确认。$/u.exec(reason)?.[1]
      if (!day || !result.ambiguities.some(note => note.message.startsWith('原文只写了“' + day + '”，请核对“')
        && note.message.endsWith('”对应的月份。'))) return [reason]
      return pending.some(point => point.needsConfirmation) ? ['原文只写了“' + day + '”，请核对年月。'] : []
    })
  }
  if (result.modelName !== 'local-rules') return result.quality.reviewReasons
  const open = pending.filter(point => point.needsConfirmation)
  const evidence = new Set(open.flatMap(point => point.evidenceIds))
  const missingMonth = result.ambiguities.some(note =>
    note.field === '日程月份' && note.evidenceIds.some(id => evidence.has(id)))
  return result.quality.reviewReasons.filter(reason => {
    if (reason === '存在模糊日期或时间') return open.length > 0
    if (reason === '请核对日程的月份') return missingMonth
    return true
  })
}

interface ScheduleItem {
  itemId: string
  pointId: string
  title: string
  rawText: string
}

function editedTime(item: DraftItem) {
  return item.history?.some(change => {
    if (change.field === '截止时间' || change.field === 'deadline') return true
    if (change.field !== '识别建议') return false
    try {
      return JSON.parse(change.before).deadline !== JSON.parse(change.after).deadline
    } catch {
      return true
    }
  })
}

/** Only an unchanged day heading with distinct, individually owned clocks.
 * Citations are deduplicated by quote. Repeated headings would otherwise combine
 * multiple schedules even across paragraphs. Never accept a source preview. */
export function daySchedule(draft: ExtractionDraft, sourceText: string) {
  const result = draft.recognitionResult
  if (!result || !sourceText || !['待确认', '部分确认'].includes(draft.status)
    || draft.workflowStatus && !['needs_review', 'partially_confirmed'].includes(draft.workflowStatus)) return
  if (result.modelName !== 'local-rules') return cloudDaySchedule(draft, result, sourceText)
  const notes = result.ambiguities.filter(note => note.field === '日程月份')
  if (notes.length !== 1 || notes[0].evidenceIds.length !== 1) return
  const id = notes[0].evidenceIds[0]
  if (new Set(result.evidence.map(e => e.id)).size !== result.evidence.length) return
  const ref = result.evidence.find(entry => entry.id === id)
  const heading = ref?.quote ?? ''
  const day = Number(heading.match(/^(\d{1,2})\s*[日号]/u)?.[1])
  const start = sourceText.indexOf(heading)
  if (!day || day > 31 || ref?.quotedText && ref.quotedText !== heading || start < 0 || start !== sourceText.lastIndexOf(heading)) return
  const prefix = sourceText.slice(0, start).replace(/[ \t]+$/u, '')
  if (prefix && !/[。，,；;！？!?\r\n]$/u.test(prefix)) return
  const group = result.timePoints.filter(point => point.evidenceIds.includes(id))
  if (group.length < 2) return
  const timezone = group[0].timezone
  if (!isValidTimeZone(timezone)) return
  const lines = sourceText.slice(start).split(/[。！？!?\r\n]/u, 1)[0].split(/[，,；;]/u)
  const scope = dailyHeadingScope()
  const tasks = tasksOf(result)
  const items: ScheduleItem[] = []
  const reference = new Date(result.createdAt)
  if (Number.isNaN(reference.getTime())) return
  for (const [index, point] of group.entries()) {
    const line = lines[index]?.trim()
    if (!line || !isDeadline(point) || point.timezone !== timezone || point.relatedTaskTempIds.length !== 1) return
    const owners = tasks.filter(task => task.timePointTempIds.includes(point.tempId))
    const [task] = owners
    if (owners.length !== 1 || task.tempId !== point.relatedTaskTempIds[0] || task.timePointTempIds.length !== 1
      || result.timePoints.some(p => p !== point && isDeadline(p) && p.relatedTaskTempIds.includes(task.tempId))) return
    if (result.materials.some(m => m.relatedTaskTempIds.length > 1 && m.relatedTaskTempIds.includes(task.tempId))) return
    const entries = draft.items.filter(item => item.suggestion.id === task.tempId)
    const [item] = entries
    if (entries.length !== 1 || draft.items.some(other => other !== item && other.id === item.id)) return
    const supported = result.evidence.some(entry => entry.id !== id && entry.quote === line && (!entry.quotedText || entry.quotedText === line)
      && point.evidenceIds.includes(entry.id) && task.evidenceIds.includes(entry.id))
    const clocks = scope(line, extractLocalTimes(line, reference, timezone), index ? '，' : '')
    const clock = clocks[0]
    if (!supported || clocks.length !== 1 || clock.calendarEvidence !== heading || !clock.hasClock || clock.hasDate
      || !/[时点:：]/u.test(clock.rawText)) return
    const tail = line.slice(clock.end)
    if (line.slice(index ? 0 : heading.length, clock.start).trim()
      || /^\s*(?:[:：+\d-]|左右|前后|之后|以后|后|上下)/u.test(tail)
      || clock.rawText + (tail.match(/^\s*(?:之前|前)/u)?.[0] ?? '') !== point.rawText) return
    if (item.status !== '待确认' || item.selected !== true || item.suggestion.deadline || editedTime(item)
      || task.inferenceLevel !== 'explicit' || point.precision !== 'vague' || point.normalizedValue !== null
      || point.selected !== false || !point.needsConfirmation || point.confidence === 0) continue
    items.push({ itemId: item.id, pointId: point.tempId, title: item.suggestion.title, rawText: point.rawText })
  }
  if (items.length) return { heading, day, timezone, items }
}

function sameDayDeadline(raw: string, date: string, zone: string) {
  const [stamp] = extractLocalTimes(raw, new Date(date + 'T12:00Z'), zone, date)
  const value = stamp?.normalizedValue
  if (!value || stamp.precision !== 'exact' || value.slice(0, 10) !== date || value.slice(16, 19) !== ':00') return
  const deadline = value.slice(0, 16)
  const instant = parseBusinessDateTime(deadline, zone)
  if (!instant || instant.getTime() !== Date.parse(value)) return
  // Local wall times can occur twice when daylight saving ends.
  const repeated = [-120, -60, -30, 30, 60, 120].some(delta =>
    instantToWallClock(new Date(instant.getTime() + delta * 60_000), zone).toISOString().slice(0, 16) === deadline)
  if (!repeated) return deadline
}

export function previewDaySchedule(draft: ExtractionDraft, sourceText: string, yearMonth: string) {
  const schedule = daySchedule(draft, sourceText)
  const items: Array<ScheduleItem & { deadline: string }> = []
  if (!schedule) return { items, error: '日程已修改或依据不足，请逐项核对时间。' }
  const date = yearMonth + '-' + String(schedule.day).padStart(2, '0')
  if (!/^\d{4}-\d{2}$/u.test(yearMonth) || !isDateOnly(date) || /^(?:1900-01-01|1970-01-01|9999-12-31)$/u.test(date)) {
    return { items, error: '请检查年月和原文中的日期。' }
  }
  for (const item of schedule.items) {
    const deadline = sameDayDeadline(item.rawText, date, schedule.timezone)
    if (!deadline || deadline < (items.at(-1)?.deadline ?? '')) {
      return { items: [], error: '时刻无效、可能跨日或有时区歧义，请逐项核对。' }
    }
    items.push({ ...item, deadline })
  }
  return { items, error: '' }
}

export function applyDaySchedule(
  draft: ExtractionDraft, sourceText: string, yearMonth: string, now = new Date().toISOString(),
): { draft: ExtractionDraft; error: string; feedback?: RecognitionFeedbackRecord } {
  const { items, error } = previewDaySchedule(draft, sourceText, yearMonth)
  if (error) return { draft, error }
  let next = draft
  for (const row of items) {
    const updated = updateReviewItem(next, row.itemId, { deadline: row.deadline }, undefined, now)
    const point = updated.recognitionResult?.timePoints.find(p => p.tempId === row.pointId)
    if (updated === next || point?.normalizedValue !== row.deadline || !point.selected || point.needsConfirmation
      || updated.items.find(item => item.id === row.itemId)?.suggestion.deadline !== row.deadline) {
      return { draft, error: '本次未填入时间，请逐项核对。' }
    }
    next = updated
  }
  if (!isRecognitionResult(next.recognitionResult)) return { draft, error: '日程校验失败，请逐项核对。' }
  return {
    draft: next, error: '',
    feedback: {
      id: 'feedback:schedule:' + draft.id + ':' + now, draftId: draft.id, action: 'modified', createdAt: now,
      originalKind: 'schedule:' + items.map(item => item.pointId).join(','),
      correctedKind: JSON.stringify({ yearMonth, deadlines: items.map(item => item.deadline) }),
    },
  }
}
