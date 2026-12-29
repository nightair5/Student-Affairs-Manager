import type { TimePoint, WorkspaceV8 } from '../domain/v2/types'
import type { Task } from '../types'
import { isDateOnly, parseBusinessDateTime } from './timeSemantics'

const deadlineTypes = ['task_deadline', 'submission_deadline', 'registration_deadline']

function deadlinesByTask(points: TimePoint[]) {
  const groups = new Map<string, TimePoint[]>()
  for (const point of points) {
    if (!deadlineTypes.includes(point.type)) continue
    const owners = new Set(point.relatedTaskIds)
    if (point.taskId) owners.add(point.taskId)
    for (const id of owners) {
      const group = groups.get(id)
      if (group) group.push(point)
      else groups.set(id, [point])
    }
  }
  return groups
}

// An explicit clear is a decision, not an invitation to select a different
// deadline. Never fall back to a result publication, event or planned start.
function preferred(points: TimePoint[], id: string) {
  const manual = points.find(p => p.legacyData?.reviewDeadlineFor === id)
  if (manual) return manual
  for (const type of deadlineTypes) {
    const point = points.find(p => p.type === type && p.normalizedValue && !p.needsConfirmation)
    if (point) return point
  }
}

function deadlineOf(point?: TimePoint) {
  return point && !point.needsConfirmation ? point.normalizedValue ?? '' : ''
}

export function withReviewDeadlines(tasks: Task[], points: TimePoint[]): Task[] {
  const groups = deadlinesByTask(points)
  return tasks.map(task => {
    const deadline = deadlineOf(preferred(groups.get(task.id) ?? [], task.id))
    return deadline === task.deadline ? task : { ...task, deadline }
  })
}

export function updatedTimePoints(current: WorkspaceV8, previous: Task[], next: Task[]): TimePoint[] {
  if (previous === next) return current.timePoints
  const prior = new Map(previous.map(t => [t.id, t.deadline]))
  const changed = next.filter(t => prior.has(t.id) && prior.get(t.id) !== t.deadline)
  if (!changed.length) return current.timePoints

  const groups = deadlinesByTask(current.timePoints)
  const tasks = new Map(current.tasks.map(t => [t.id, t]))
  const linked = new Set(current.materials.map(m => m.deadlineTimePointId))
  for (const event of current.events) {
    linked.add(event.startTimePointId)
    linked.add(event.endTimePointId)
  }
  const used = new Set(current.timePoints.map(p => p.id))
  const edits = new Map<string, TimePoint>()
  const created: TimePoint[] = []
  for (const row of changed) {
    const task = tasks.get(row.id)
    if (!task) throw new Error('TASK_DEADLINE_OWNER_MISSING')
    const points = groups.get(task.id) ?? []
    const active = preferred(points, task.id)
    if (deadlineOf(active) === row.deadline) continue
    if (deadlineOf(active) !== prior.get(task.id)) throw new Error('TASK_DEADLINE_CONFLICT')
    if (row.deadline && !isDateOnly(row.deadline) && !parseBusinessDateTime(row.deadline, current.settings.defaultTimezone)) {
      throw new Error('TASK_DEADLINE_INVALID')
    }

    // Only a private deadline may be edited in place. In particular, a
    // material can refer to this point even if the reverse link is absent.
    const target = points.length === 1 ? points[0] : points.find(p => p.legacyData?.reviewDeadlineFor === task.id)
    const privatePoint = target && !target.eventId && !target.materialId && !target.relatedMaterialIds.length
      && !linked.has(target.id) && (!target.taskId || target.taskId === task.id)
      && target.relatedTaskIds.every(id => id === task.id) ? target : undefined
    const dateOnly = isDateOnly(row.deadline)
    const precision: TimePoint['precision'] = !row.deadline ? 'vague' : dateOnly ? 'date_only' : 'exact'
    const value = {
      normalizedValue: row.deadline || null,
      timezone: !row.deadline || dateOnly ? null : current.settings.defaultTimezone,
      isAllDay: dateOnly, precision,
      needsConfirmation: !row.deadline, updatedAt: row.updatedAt,
      legacyData: { ...privatePoint?.legacyData, reviewDeadlineFor: task.id },
    }
    if (privatePoint) {
      edits.set(privatePoint.id, { ...privatePoint, ...value })
    } else {
      const base = 'review-deadline-' + task.id
      let id = base
      for (let n = 2; used.has(id); n++) id = base + '-' + n
      used.add(id)
      created.push({
        ...value, id, type: 'task_deadline', rawText: '用户手动编辑的任务截止时间',
        taskId: task.id, projectId: task.projectId, milestoneId: null, materialId: null, eventId: null,
        relatedTaskIds: [task.id], relatedMaterialIds: [], createdAt: row.updatedAt,
      })
    }
  }
  if (!created.length && !edits.size) return current.timePoints
  return [...created, ...current.timePoints.map(point => edits.get(point.id) ?? point)]
}
