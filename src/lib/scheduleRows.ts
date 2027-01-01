import type { DirectScheduleBatch } from '../domain/v2/directScheduleUndo'
import type { Event, Task } from '../types'
import { calendarPoint } from './calendarEvents'
import { DEFAULT_WORKSPACE_TIMEZONE } from './timeSemantics'

const dateFormat = new Intl.DateTimeFormat('zh-CN', { weekday: 'short' })
export function shortDay(day: string, year = new Date().getFullYear()) {
  const date = new Date(day + 'T12:00')
  return (date.getFullYear() !== year ? date.getFullYear() + '年' : '') + (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + dateFormat.format(date)
}

// Read the current entities again, so edits, completion and local calendar dates
// always agree with the main workspace. Suggested work slots never become deadlines.
export function scheduleRows(
  batch: Pick<DirectScheduleBatch, 'taskIds' | 'eventIds'>,
  tasks: Task[], events: Event[],
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_WORKSPACE_TIMEZONE,
) {
  const taskIds = new Set(batch.taskIds)
  const eventIds = new Set(batch.eventIds)
  return [
    ...tasks.filter(task => taskIds.has(task.id)).map(task => ({
      task, id: task.id, title: task.title,
      start: calendarPoint(task.deadline, zone), end: null,
      note: task.materials.map(material => material.name).join('、'),
    })),
    ...events.filter(event => eventIds.has(event.id) && !event.needsConfirmation).map(event => ({
      task: null, id: event.id, title: event.title,
      start: calendarPoint(event.startAt, zone), end: calendarPoint(event.endAt, zone),
      note: event.location?.replace(/^到(?=.{2,}(?:厅|楼|室|馆|场|中心|校区))/u, '') ?? '',
    })),
  ].sort((a, b) => {
    const left = a.start?.sortKey ?? '~'
    const right = b.start?.sortKey ?? '~'
    return left < right ? -1 : left > right ? 1 : 0
  })
    .map(row => {
      const { task, start, end } = row
      const label = task?.status === '已完成' ? '已完成' : task ? (start ? '截止' : '待办') : '活动'
      const time = start?.time ?? (start ? '未注明时刻' : '')
      const until = end && start && end.sortKey > start.sortKey
        ? [start.dateKey === end.dateKey ? '' : shortDay(end.dateKey), end.time].filter(Boolean).join(' ') : ''
      return { ...row, label, day: start ? shortDay(start.dateKey) : '待安排', clock: time + (until ? ' – ' + until : '') }
    })
}

export function scheduleText(rows: ReturnType<typeof scheduleRows>) {
  return rows.map(row => [row.day, row.clock, row.label, row.title, row.note].filter(Boolean).join(' · ')).join('\n')
}
