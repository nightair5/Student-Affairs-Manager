import type { Event, Task } from '../types'
import { localDateKey } from './calendar'
import { calendarPoint } from './calendarEvents'
import type { EventPreparation } from './eventPreparation'
import { calculateTaskPriority, getFocusTasks, type TaskPriorityResult } from './taskLogic'
import { addDateOnlyDays, DEFAULT_WORKSPACE_TIMEZONE } from './timeSemantics'

export type Preparations = ReadonlyMap<string, EventPreparation>

export function preparationTexts(group?: EventPreparation) {
  const pending = new Set(group?.pendingInstructions?.map(text => text.trim()).filter(Boolean))
  const notes = new Set(group?.notes.map(text => text.trim()).filter(text => text && !pending.has(text)))
  return { notes: [...notes], pendingInstructions: [...pending] }
}

type Point = ReturnType<typeof calendarPoint>
export interface TimelineTask {
  kind: 'task'
  task: Task
  point: Point
  priority: TaskPriorityResult
  later: boolean
  focus: boolean
}

export interface TimelineEvent {
  kind: 'event'
  event: Event
  point: Point
  end: Point
  tasks: TimelineTask[]
  notes: string[]
  pendingInstructions: string[]
  near: boolean
  ongoing: boolean
  firstPrep: boolean
}

type Entry = TimelineEvent | TimelineTask
export interface TimelineSection {
  key: string
  items: Entry[]
}

function compare(key1: string, key2: string) {
  return key1 < key2 ? -1 : key1 > key2 ? 1 : 0
}

export function buildActionTimeline(
  tasks: Task[], events: Event[], preparations: Preparations, now: Date,
) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_WORKSPACE_TIMEZONE
  const today = localDateKey(now)
  const nearEnd = addDateOnlyDays(today, 2)
  const focus = new Set(getFocusTasks(tasks, now).map(task => task.id))
  const byId = new Map<string, TimelineTask>()
  for (const task of tasks) {
    const priority = calculateTaskPriority(task, tasks, now)
    const later = !priority.isPinned && (priority.isSnoozed || priority.risks.includes('有依赖'))
    byId.set(task.id, {
      kind: 'task', task, point: calendarPoint(task.deadline, zone), priority, later,
      focus: !later && focus.has(task.id),
    })
  }
  const linked = new Set<string>()
  const agenda: { key: string; sort: string; item: Entry }[] = []
  for (const event of events) {
    if (event.needsConfirmation) continue
    const point = calendarPoint(event.startAt, zone)
    const until = calendarPoint(event.endAt, zone)
    const end = point && until && until.sortKey > point.sortKey ? until : null
    const ongoing = Boolean(point && point.dateKey < today && end &&
      (end.dateKey > today || (end.dateKey === today && !end.sortKey.endsWith('T00:00:00'))))
    const past = point && point.dateKey < today && !ongoing
    const group = preparations.get(event.id)
    const members: TimelineTask[] = []
    for (const id of group?.taskIds ?? []) {
      const member = byId.get(id)
      if (!member || linked.has(id)) continue
      // Never tuck an unfinished obligation into the archive of past events.
      if (past && member.task.status !== '已完成') continue
      members.push(member)
      linked.add(id)
    }
    members.sort((a, b) => compare(a.point?.sortKey ?? '~', b.point?.sortKey ?? '~'))
    const earliest = members.find(m => m.point && m.task.status !== '已完成' && !m.later)?.point
    // Give the group its first actionable day. The event keeps its own date
    // and calendar target even when registration is due several days earlier.
    const firstPrep = Boolean(earliest && (!point || earliest.sortKey < point.sortKey))
    const sort = firstPrep && earliest ? earliest.sortKey : ongoing ? today : point?.sortKey ?? '~'
    agenda.push({
      key: past ? 'past' : sort === '~' ? 'undated' : sort.slice(0, 10),
      sort, item: {
        kind: 'event', event, point, end, tasks: members,
        ...preparationTexts(group),
        near: Boolean(point && point.dateKey >= today && point.dateKey <= nearEnd),
        ongoing, firstPrep,
      },
    })
  }
  for (const item of byId.values()) {
    if (item.task.status === '已完成' || linked.has(item.task.id)) continue
    agenda.push({
      key: item.later ? 'later' : item.point?.dateKey ?? 'undated',
      sort: item.point?.sortKey ?? '~', item,
    })
  }
  const order: Record<string, string> = { undated: 'a', later: 'b', past: 'c' }
  agenda.sort((a, b) => compare(order[a.key] ?? a.key, order[b.key] ?? b.key)
    || (a.key === 'past' ? compare(b.sort, a.sort) : compare(a.sort, b.sort)))
  const sections: TimelineSection[] = []
  for (const { key, item } of agenda) {
    const last = sections.at(-1)
    if (last?.key === key) last.items.push(item)
    else sections.push({ key, items: [item] })
  }
  return sections
}
