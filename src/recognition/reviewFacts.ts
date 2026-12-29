import type { DraftItem, ExtractionDraft } from '../types'
import type { RecognitionResult, TimePointSuggestionV2 } from './types'

export const reviewPlaceholder = '补充步骤（请编辑）'

export function isReviewPlaceholder(item: DraftItem) {
  return item.suggestion.title.trim() === reviewPlaceholder
}

// Equality may be incidental when a user types through their own next
// action. Look back only to the last change of either field, ignoring status,
// split records and older history that has no suggestion snapshot.
function followsTitle(item: DraftItem) {
  const { title, nextAction, id } = item.suggestion
  if (title !== nextAction) return false
  const history = item.history ?? []
  for (let index = history.length - 1; index >= 0; index--) {
    const entry = history[index]
    if (entry.action !== 'updated' || entry.field !== '识别建议' || entry.entityId !== item.id) continue
    let before: unknown
    try { before = JSON.parse(entry.before) } catch { continue }
    if (!before || typeof before !== 'object' || !('id' in before) || before.id !== id
      || !('title' in before) || typeof before.title !== 'string'
      || !('nextAction' in before) || typeof before.nextAction !== 'string') continue
    if (before.title !== title || before.nextAction !== nextAction) return before.title === before.nextAction
  }
  return true
}

export function reviewTitle(item: DraftItem, title: string) {
  return followsTitle(item) ? { title, nextAction: title } : { title }
}

export function tasksOf(result: RecognitionResult) {
  return [
    ...result.standaloneTasks,
    ...result.milestones.flatMap((stage) => [...stage.tasks, ...stage.workPackages.flatMap((group) => group.tasks)]),
  ]
}

export function isDeadline(point: TimePointSuggestionV2) {
  return point.type === 'task_deadline' || point.type === 'submission_deadline' || point.type === 'registration_deadline'
}

// Keep distinct roles such as planned starts. A reverse-only old deadline must
// not compete with a current deadline referenced by the task itself.
export function reviewTaskTimePoints(result: RecognitionResult, taskId: string): TimePointSuggestionV2[] {
  const task = tasksOf(result).find((candidate) => candidate.tempId === taskId)
  if (!task) return []
  const linked = result.timePoints.filter((point) => point.relatedTaskTempIds.includes(taskId)
    && point.type !== 'event_start' && point.type !== 'event_end')
  const hasDeadline = linked.some((point) => isDeadline(point) && task.timePointTempIds.includes(point.tempId))
  return linked.filter((point) => !hasDeadline || !isDeadline(point) || task.timePointTempIds.includes(point.tempId))
}

export function materialChoices(draft: ExtractionDraft, taskId: string) {
  const result = draft.recognitionResult
  if (!result) return []
  return result.ambiguities.filter(entry => entry.field === '材料选择').flatMap(entry => {
    const choices = result.materials.filter(material => material.relatedTaskTempIds.includes(taskId)
      && !material.required && material.evidenceIds.some(id => entry.evidenceIds.includes(id)))
    return choices.length > 1 ? [choices] : []
  })
}
