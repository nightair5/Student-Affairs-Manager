import type { Event, ExtractionDraft, RecognitionFeedbackRecord } from '../types'

type Decision = 'ignored' | 'restored'

function eventId(draft: ExtractionDraft, tempId: string) {
  return 'event:' + draft.id + ':' + tempId
}

function visibleEvents(
  draft: ExtractionDraft, savedEvents: Event[], feedback: RecognitionFeedbackRecord[], ignored: boolean,
) {
  if (draft.workflowStatus === 'archived' || draft.workflowStatus === 'processing' || draft.workflowStatus === 'failed') return []
  const ignoredKeys = new Set<string>()
  // Feedback is append-only. A clock adjustment or a timestamp tie must not
  // override the last explicit decision. Time edits and checkbox changes do not count.
  for (const change of feedback) {
    if (change?.draftId !== draft.id || typeof change.originalKind !== 'string' || !change.originalKind.startsWith('event:')) continue
    if (change.action === 'rejected' && change.correctedKind === 'ignored') ignoredKeys.add(change.originalKind)
    if (change.action === 'modified' && change.correctedKind === 'restored') ignoredKeys.delete(change.originalKind)
  }
  const saved = new Set(savedEvents.map(event => event.id))
  return draft.recognitionResult?.events.filter(event =>
    !saved.has(eventId(draft, event.tempId)) && ignoredKeys.has('event:' + event.tempId) === ignored) ?? []
}

export function pendingEvents(draft: ExtractionDraft, savedEvents: Event[], feedback: RecognitionFeedbackRecord[] = []) {
  return visibleEvents(draft, savedEvents, feedback, false)
}

export function ignoredEvents(draft: ExtractionDraft, savedEvents: Event[], feedback: RecognitionFeedbackRecord[]) {
  return visibleEvents(draft, savedEvents, feedback, true)
}

export function setEventDisposition(
  draft: ExtractionDraft, savedEvents: Event[], feedback: RecognitionFeedbackRecord[],
  tempId: string, decision: Decision, now = new Date().toISOString(),
): { draft: ExtractionDraft; error: string; feedback?: RecognitionFeedbackRecord } {
  const result = draft.recognitionResult
  const ignored = decision === 'ignored'
  const candidates = visibleEvents(draft, savedEvents, feedback, !ignored)
  const matches = candidates.filter(event => event.tempId === tempId)
  if (!result || matches.length !== 1) return { draft, error: '活动状态已变化，请重新核对。' }
  const change: RecognitionFeedbackRecord = {
    id: 'feedback:' + eventId(draft, tempId) + ':' + now + ':' + feedback.length,
    draftId: draft.id, originalKind: 'event:' + tempId, correctedKind: decision,
    action: ignored ? 'rejected' : 'modified', createdAt: now,
  }
  const pending = !ignored || candidates.length > 1 || draft.items.some(item => item.status === '待确认')
  const accepted = draft.items.some(item => item.status === '已确认')
    || result.events.some(event => savedEvents.some(saved => saved.id === eventId(draft, event.tempId)))
  return {
    draft: {
      ...draft, updatedAt: now,
      status: pending ? (accepted ? '部分确认' : '待确认') : accepted ? '已确认' : '已拒绝',
      recognitionResult: {
        ...result, events: result.events.map(event => event === matches[0] ? { ...event, selected: false } : event),
      },
    },
    feedback: change, error: '',
  }
}
