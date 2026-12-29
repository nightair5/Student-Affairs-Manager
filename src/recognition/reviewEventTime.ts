import { workspaceSnapshotHash } from '../domain/v2/migration'
import { isDateOnly, parseBusinessDateTime, resolveWorkspaceTimeZone } from '../lib/timeSemantics'
import type { Event, ExtractionDraft, RecognitionFeedbackRecord } from '../types'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'
import type { TimePointSuggestionV2 } from './types'

type Endpoint = 'start' | 'end'
type Edit = { draft: ExtractionDraft; error: string; feedback?: RecognitionFeedbackRecord }

function validInput(value: string, timezone: string) {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/u.test(value)
    && !/^(?:1900-01-01|1970-01-01|9999-12-31)T/u.test(value)
    && isDateOnly(value.slice(0, 10)) && Boolean(parseBusinessDateTime(value, timezone))
}

// Keep the recognition point intact. Its ID is the stable link back to the
// original quote after reloading or reordering the list of pending points.
function prefix(eventId: string, endpoint: Endpoint, original?: TimePointSuggestionV2) {
  return 'manual-event-' + endpoint + '-' + workspaceSnapshotHash([eventId, original?.tempId]).slice(-8) + '-'
}

export function updateEventTime(
  draft: ExtractionDraft, savedEvents: Event[], eventId: string, endpoint: Endpoint, value: string,
  now = new Date().toISOString(),
): Edit {
  const result = draft.recognitionResult
  const savedId = 'event:' + draft.id + ':' + eventId
  if (!result || draft.workflowStatus === 'archived' || savedEvents.some(event => event.id === savedId)) {
    return { draft, error: '只可修改待确认活动的时间。' }
  }
  const matches = result.events.filter(event => event.tempId === eventId)
  if (matches.length !== 1) return { draft, error: '找不到对应的活动，请重新核对。' }
  const event = matches[0]
  const key = endpoint === 'start' ? 'startTimePointTempId' : 'endTimePointTempId'
  const type = endpoint === 'start' ? 'event_start' : 'event_end'
  const points = result.timePoints.filter(point => point.tempId === event[key])
  if (points.length > 1 || (points.length && points[0].type !== type)) {
    return { draft, error: '活动的时间关联异常，请核对原文后重新整理。' }
  }
  const current = points[0]
  const otherId = endpoint === 'start' ? event.endTimePointTempId : event.startTimePointTempId
  const other = result.timePoints.find(point => point.tempId === otherId)
  const timezone = resolveWorkspaceTimeZone(current?.timezone ?? other?.timezone)
  if (value && !validInput(value, timezone)) return { draft, error: '请填写有效的活动日期和具体时间。' }
  if (!value && (!current || (!current.normalizedValue && current.needsConfirmation))) return { draft, error: '' }
  if (value && current?.normalizedValue && current.precision === 'exact' && !current.needsConfirmation && current.selected !== false
    && parseBusinessDateTime(current.normalizedValue, timezone)?.getTime() === parseBusinessDateTime(value, timezone)?.getTime()) {
    return { draft, error: '' }
  }

  const origins = current?.tempId.startsWith('manual-event-')
    ? [undefined, ...result.timePoints.filter(point => point !== current && point.type === type)]
      .filter(source => current.tempId.startsWith(prefix(eventId, endpoint, source)))
    : []
  if (origins.length > 1) return { draft, error: '无法唯一确定原时间，请核对后重试。' }
  const manual = origins.length === 1
  const source = manual ? origins[0] : current
  const tasks = tasksOf(result)
  const replaceable = manual && current && !result.events.some(entry => entry !== event
    && (entry.startTimePointTempId === current.tempId || entry.endTimePointTempId === current.tempId))
    && !tasks.some(task => task.timePointTempIds.includes(current.tempId))
  const occupied = new Set([...result.timePoints, ...result.materials, ...result.events, ...tasks].map(entry => entry.tempId))
  let serial = 1
  const stem = prefix(eventId, endpoint, source)
  while (occupied.has(stem + serial)) serial++
  const tempId = replaceable ? current.tempId : stem + serial
  // An optional end that never appeared in the notice can be removed entirely.
  // Clearing an evidenced time must never silently reconfirm the previous date.
  const restore = !value && (!source || (!source.normalizedValue && source.needsConfirmation))
  const edited: TimePointSuggestionV2 = {
    tempId, type, timezone, normalizedValue: value || null,
    rawText: value ? (endpoint === 'start' ? '用户填写活动开始时间' : '用户填写活动结束时间') : source?.rawText ?? '',
    evidenceIds: value ? [] : source?.evidenceIds ?? [], relatedTaskTempIds: [], relatedMaterialTempIds: [],
    precision: value ? 'exact' : 'vague', isAllDay: false, needsConfirmation: !value, selected: Boolean(value),
    confidence: value ? 1 : 0,
  }
  const target = restore ? source : edited
  const timePoints = replaceable ? result.timePoints.filter(point => point !== current) : [...result.timePoints]
  if (!restore && timePoints.length >= 60) return { draft, error: '这份通知已有 60 个时间点，请分段整理。原时间已保留。' }
  if (!restore) timePoints.push(edited)
  const next = {
    ...result, timePoints,
    events: result.events.map(entry => entry === event ? { ...event, [key]: target?.tempId ?? null } : entry),
  }
  if (!isRecognitionResult(next)) return { draft, error: '未能保存活动时间，请检查识别内容或分段整理。' }

  // Event-only drafts have no DraftItem history. Return the change for the
  // existing feedback log, without copying the event title or source text.
  const snapshot = (point: TimePointSuggestionV2 | undefined) => JSON.stringify({
    eventId, endpoint, value: point?.normalizedValue ?? null, timezone: point?.timezone ?? null,
  })
  const originalKind = snapshot(current)
  const correctedKind = snapshot(target)
  return {
    draft: { ...draft, recognitionResult: next, updatedAt: now }, error: '',
    feedback: {
      id: 'feedback:' + draft.id + ':' + now + ':' + workspaceSnapshotHash([originalKind, correctedKind]),
      draftId: draft.id, originalKind, correctedKind, action: 'modified', createdAt: now,
    },
  }
}
