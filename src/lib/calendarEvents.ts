import type { Event, Task } from '../types'
import type { DaySummary } from './calendar'
import { calculateTaskPriority } from './taskLogic'
import { DEFAULT_WORKSPACE_TIMEZONE, instantToWallClock, isDateOnly, parseBusinessDateTime } from './timeSemantics'

interface CalendarPoint {
  dateKey: string
  time: string | null
  sortKey: string
}

export type AgendaEntry =
  | { kind: 'task'; task: Task; start: CalendarPoint }
  | { kind: 'event'; event: Event; start: CalendarPoint; end: CalendarPoint | null }

export function calendarPoint(value: string | null, zone: string): CalendarPoint | null {
  if (!value || !isDateOnly(value.slice(0, 10))) return null
  // A date-only entry has no clock. Sort it after known times, without assigning midnight.
  if (isDateOnly(value)) return { dateKey: value, time: null, sortKey: value + '~' }
  const instant = parseBusinessDateTime(value, zone)
  if (!instant) return null
  const local = instantToWallClock(instant, zone).toISOString()
  return { dateKey: local.slice(0, 10), time: local.slice(11, 16), sortKey: local.slice(0, 19) }
}

export function buildCalendarAgenda(
  tasks: Task[], events: Event[], visibleDays: string[],
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_WORKSPACE_TIMEZONE,
) {
  const entries: AgendaEntry[] = []
  for (const task of tasks) {
    const start = calendarPoint(task.deadline, zone)
    if (start) entries.push({ kind: 'task', task, start })
  }
  for (const event of events) {
    if (event.needsConfirmation) continue
    const start = calendarPoint(event.startAt, zone)
    if (!start) continue
    const end = calendarPoint(event.endAt, zone)
    entries.push({ kind: 'event', event, start, end: end && end.sortKey >= start.sortKey ? end : null })
  }
  entries.sort((a, b) => a.start.sortKey < b.start.sortKey ? -1 : a.start.sortKey > b.start.sortKey ? 1 : 0)
  const byDate = new Map<string, AgendaEntry[]>()
  // Bound expansion to the visible grid. The same read-only event backs all occupied dates.
  for (const date of visibleDays) {
    const day = entries.filter(entry => {
      if (entry.start.dateKey === date) return true
      if (entry.kind !== 'event' || !entry.end || entry.start.dateKey > date) return false
      return date < entry.end.dateKey || (date === entry.end.dateKey && !entry.end.sortKey.endsWith('T00:00:00'))
    })
    if (day.length) byDate.set(date, day)
  }
  return { entries, byDate }
}

export function agendaTime(entry: AgendaEntry, date: string): string {
  if (entry.kind === 'event' && entry.start.dateKey < date && entry.end) {
    return entry.end.dateKey === date && entry.end.time ? '至' + entry.end.time : '跨日'
  }
  return entry.start.time ?? '仅日期'
}

export function summarizeAgendaDay(items: AgendaEntry[], date: string, tasks?: Task[], now = new Date()): DaySummary | null {
  if (!items.length) return null
  const active = items.filter(item => item.kind === 'event' || item.task.status !== '已完成')
  const first = active[0] ?? items[0]
  const title = [...(first.kind === 'event' ? first.event.title : first.task.title).trim()]
  const short = title.slice(0, 11).join('') + (title.length > 11 ? '…' : '')
  return {
    total: items.length,
    active: active.length,
    completed: items.length - active.length,
    headline: active.length ? short : '已完成 ' + items.length + ' 项',
    compactHeadline: active.length ? title.slice(0, 4).join('') : '已完成',
    timeLabel: agendaTime(first, date),
    riskCount: active.filter(item => item.kind === 'task' && calculateTaskPriority(item.task, tasks, now).risks.length > 0).length,
  }
}
