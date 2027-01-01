import { displayedTaskMinutes } from '../lib/taskDuration'
import { selectionFromDraftItems, type DomainCommitSelection } from '../domain/v2/domainCommit'
import { isDateOnly, parseBusinessDateTime } from '../lib/timeSemantics'
import type { DraftItem, ParsedSuggestion } from '../types'
import type { RecognitionResult, TaskSuggestionV2, TimePointSuggestionV2 } from './types'
import { isDeadline, reviewTaskTimePoints, tasksOf } from './reviewFacts'
export { isDeadline, isReviewPlaceholder, reviewPlaceholder, reviewTaskTimePoints, tasksOf } from './reviewFacts'

function endpoint(point: TimePointSuggestionV2 | undefined, type: 'event_start' | 'event_end') {
  if (!point?.normalizedValue || point.type !== type || point.selected === false || point.needsConfirmation) return null
  const date = point.normalizedValue.slice(0, 10)
  if (!isDateOnly(date)) return null
  if (point.precision === 'date_only' && point.isAllDay && point.normalizedValue === date) return { date, instant: null }
  if (point.precision !== 'exact' || point.isAllDay) return null
  const instant = parseBusinessDateTime(point.normalizedValue, point.timezone)
  return instant ? { date, instant } : null
}

// The review form also contains display defaults. Copying the whole form into
// taskOverrides would replace source quotes, time precision and nullable facts.
function changedFields(result: RecognitionResult, task: TaskSuggestionV2, edit: ParsedSuggestion) {
  const changes: Partial<ParsedSuggestion> = {}
  if (edit.title !== task.title) changes.title = edit.title
  if (edit.description !== task.description) changes.description = edit.description
  if (edit.category !== (result.projectSuggestion?.category.value ?? '其他')) changes.category = edit.category
  if (edit.nextAction !== task.actionVerb + task.actionObject) changes.nextAction = edit.nextAction
  if (edit.estimatedMinutes !== displayedTaskMinutes(task.estimatedMinutes)) changes.estimatedMinutes = edit.estimatedMinutes
  const firstPoint = result.timePoints.find((point) => point.tempId === task.timePointTempIds[0])
  const matchesOriginal = firstPoint?.normalizedValue === edit.deadline
    || reviewTaskTimePoints(result, task.tempId).some((point) => isDeadline(point) && point.normalizedValue === edit.deadline)
  if (edit.deadline && !matchesOriginal) changes.deadline = edit.deadline
  return changes
}

export function reviewSelection(
  result: RecognitionResult,
  items: DraftItem[],
  mode: 'batch' | 'single' = 'batch',
): DomainCommitSelection {
  const tasks = new Map(tasksOf(result).map((task) => [task.tempId, task]))
  const selection = selectionFromDraftItems(result, items.filter((item) => {
    const task = tasks.get(item.suggestion.id)
    return task && (item.selected ?? (task.selected !== false && task.inferenceLevel === 'explicit'))
  }))
  const selectedTasks = new Set(selection.taskTempIds)
  const selectedTimes = new Set(selection.taskTempIds.flatMap((id) =>
    reviewTaskTimePoints(result, id).filter((point) => point.selected !== false).map((point) => point.tempId)))
  const points = new Map(result.timePoints.map((point) => [point.tempId, point]))
  const eventTempIds: string[] = []
  for (const event of result.events) {
    if (!(event.selected ?? event.inferenceLevel === 'explicit') || !event.startTimePointTempId) continue
    const point = points.get(event.startTimePointTempId)
    const start = endpoint(point, 'event_start')
    if (!point || !start) continue
    if (mode === 'single' && !point.relatedTaskTempIds.some((id) =>
      selectedTasks.has(id) && tasks.get(id)?.timePointTempIds.includes(point.tempId))) continue
    if (event.endTimePointTempId) {
      const end = endpoint(points.get(event.endTimePointTempId), 'event_end')
      if (!end || (end.instant && start.instant ? end.instant < start.instant : end.date < start.date)) continue
    }
    eventTempIds.push(event.tempId)
    selectedTimes.add(point.tempId)
    if (event.endTimePointTempId) selectedTimes.add(event.endTimePointTempId)
  }
  const overrides = new Map<string, Partial<ParsedSuggestion>>()
  for (const { suggestion } of items) {
    const task = tasks.get(suggestion.id)
    if (!task || !selectedTasks.has(suggestion.id)) continue
    const changes = changedFields(result, task, suggestion)
    if (Object.keys(changes).length) overrides.set(task.tempId, changes)
  }
  return {
    ...selection,
    eventTempIds,
    timePointTempIds: [...selectedTimes],
    rejectedTempIds: items.filter((item) => item.status === '已拒绝').map((item) => item.suggestion.id),
    taskOverrides: Object.fromEntries(overrides),
  }
}
