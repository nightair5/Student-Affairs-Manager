import { instantToWallClock, isDateOnly, isValidTimeZone, parseBusinessDateTime } from '../lib/timeSemantics'
import type { ExtractionDraft, Task } from '../types'
import { isDeadline, reviewTaskTimePoints, tasksOf } from './reviewFacts'

interface Deadline {
  itemId: string
  title: string
  value: string
  zone: string
  instant: Date | null
}

type SavedStep = Pick<Task, 'id' | 'title' | 'deadline' | 'status'>
export interface DeadlineOrderNote { before: Deadline; after: Deadline; zone: string }

function reversed(before: Deadline, after: Deadline) {
  // Date-only deadlines don't imply midnight. Compare calendar days in
  // the zone of the date-only endpoint, or instants when both have a time.
  if (before.instant && after.instant) return before.instant > after.instant
  if (before.instant) return instantToWallClock(before.instant, after.zone).toISOString().slice(0, 10) > after.value
  if (after.instant) return before.value > instantToWallClock(after.instant, before.zone).toISOString().slice(0, 10)
  return before.zone === after.zone && before.value > after.value
}

// A later deadline doesn't prevent finishing early. Keep this advisory
// separate from blocking dependency checks and from the commit selection.
export function reviewDeadlineOrder(draft: ExtractionDraft, savedTasks: SavedStep[] = []): DeadlineOrderNote[] {
  const result = draft.recognitionResult
  if (!result) return []
  const tasks = tasksOf(result)
  const linked = tasks.filter(task => task.dependencyTempIds.length)
  if (!linked.length) return []
  const related = new Set(linked.flatMap(task => [task.tempId, ...task.dependencyTempIds]))
  const deadlines = new Map<string, Deadline>()
  for (const item of draft.items) {
    const id = item.suggestion.id
    const saved = item.status === '已确认'
    if (!related.has(id) || item.status === '已拒绝' || !saved && item.selected === false) continue
    if (tasks.filter(t => t.tempId === id).length !== 1 || draft.items.filter(i => i.suggestion.id === id).length !== 1) continue
    const points = reviewTaskTimePoints(result, id).filter(t => isDeadline(t) && t.selected !== false)
    if (points.length !== 1 || !isValidTimeZone(points[0].timezone)) continue
    const [point] = points
    const current = saved ? savedTasks.find(t => t.id === 'task:' + draft.id + ':' + id) : undefined
    if (saved && (!current || current.status === '已完成')) continue
    const value = current ? current.deadline : point.normalizedValue
    if (!value || !isDateOnly(value.slice(0, 10))) continue
    const day = isDateOnly(value)
    if (!saved && (point.needsConfirmation || point.precision !== (day ? 'date_only' : 'exact') || point.isAllDay !== day)) continue
    const instant = day ? null : parseBusinessDateTime(value, point.timezone)
    if (!day && !instant) continue
    deadlines.set(id, { itemId: item.id, title: current?.title ?? item.suggestion.title, value, zone: point.timezone, instant })
  }
  const notes: DeadlineOrderNote[] = []
  for (const task of linked) {
    const after = deadlines.get(task.tempId)
    if (!after || !draft.items.some(item => item.id === after.itemId && item.status === '待确认')) continue
    for (const id of new Set(task.dependencyTempIds)) {
      const before = deadlines.get(id)
      if (before && reversed(before, after)) notes.push({ before, after, zone: before.instant ? after.zone : before.zone })
    }
  }
  return notes
}
