export { buildReviewPlan, reviewPlanInput } from './reviewCommit'
import { pendingEvents } from './eventDisposition'
export { ignoredEvents, pendingEvents, setEventDisposition } from './eventDisposition'
import { setReviewMaterial } from './reviewMaterials'
export { setTaskSelection } from './reviewMaterials'
import { manualEntryFields } from './manualEntry'
import type { ExtractionDraft as PersistedDraft, WorkspaceV8 } from '../domain/v2/types'
import type { DraftItem, Event, ExtractionDraft, RecognitionFeedbackRecord, Task } from '../types'
import { materialChoices, tasksOf } from './reviewFacts'
export { materialChoices } from './reviewFacts'

// This adapter reads the original decision only for items without a saved user
// choice. It never rebuilds independent v8 facts from the review form.
export function reviewDraft(
  draft: ExtractionDraft, persisted?: PersistedDraft, feedback: RecognitionFeedbackRecord[] = [], savedEvents?: Event[],
): ExtractionDraft {
  const result = draft.recognitionResult
  if (!result || !persisted) return draft
  const recorded = persisted.legacyData?.v7Record
  const previous = recorded && typeof recorded === 'object' && !Array.isArray(recorded) && Array.isArray(recorded.items)
    ? recorded.items : []
  const choices = new Set(previous.flatMap(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.selected !== 'boolean') return []
    return [item.id]
  }))
  const tasks = new Map(tasksOf(result).map(task => [task.tempId, task]))
  const manual = manualEntryFields(result)
  const items = draft.items.map((item): DraftItem => {
    const task = tasks.get(item.suggestion.id)
    if (!task) return item
    const reopened = item.status === '已拒绝'
      && item.history?.filter(entry => entry.field === '确认状态').at(-1)?.action === 'reopened'
    const refs = result.evidence.filter(ref => task.evidenceIds.includes(ref.id))
    return {
      ...item, status: reopened ? '待确认' : item.status,
      selected: choices.has(item.id) ? item.selected : task.selected !== false && task.inferenceLevel === 'explicit',
      suggestion: { ...item.suggestion, ...(!choices.has(item.id) && manual), evidenceRefs: refs },
    }
  })
  // Hydrate saved choices even for older archived drafts, but never reopen
  // them until the student requests it.
  if (persisted.status === 'archived') return { ...draft, items }
  const pendingEvent = pendingEvents(draft, savedEvents ?? [], feedback)
    .some(event => savedEvents !== undefined || !persisted.acceptedEntityTempIds.includes(event.tempId))
  const pending = items.some(item => item.status === '待确认') || pendingEvent
  const accepted = persisted.acceptedEntityTempIds.length > 0
  const status = pending ? (accepted ? '部分确认' : '待确认')
    : accepted ? '已确认' : items.length || result.events.length ? '已拒绝' : draft.status
  return { ...draft, items, status }
}

export function reviewTask(task: Task, saved?: WorkspaceV8['tasks'][number]): Task {
  const legacy = saved?.legacyData
  const recorded = legacy?.v7Record
  if (recorded && typeof recorded === 'object' && !Array.isArray(recorded)
    && Array.isArray(recorded.history) && recorded.history.some(change => change && typeof change === 'object'
      && !Array.isArray(change) && change.field === '优先级')) {
    if (recorded.priority === '高' || recorded.priority === '中' || recorded.priority === '低') {
      return { ...task, priority: recorded.priority }
    }
  }
  const priority = legacy?.priority ?? legacy?.prioritySuggestion
  if (priority === 'urgent' || priority === 'high') return { ...task, priority: '高' }
  if (priority === 'low') return { ...task, priority: '低' }
  return task
}

export function toggleReviewMaterial(draft: ExtractionDraft, tempId: string, selected: boolean) {
  const active = draft.items.filter(item => item.status === '待确认' && item.selected !== false)
  const group = active.flatMap(item => materialChoices(draft, item.suggestion.id))
    .find(choices => choices.some(material => material.tempId === tempId))
  const now = new Date().toISOString()
  const changed = setReviewMaterial(draft, tempId, selected, now)
  if (!group || !selected || changed === draft) return changed
  return group.reduce((current, option) => option.tempId === tempId ? current
    : setReviewMaterial(current, option.tempId, false, now), changed)
}
