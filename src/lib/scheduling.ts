import type { CourseBlock, Event, Task } from '../types'
import { calculateTaskPriority } from './taskLogic'
import {
  DEFAULT_WORKSPACE_TIMEZONE, addDateOnlyDays, instantToWallClock, isDateOnly, isValidTimeZone, parseBusinessDateTime,
} from './timeSemantics'

export interface SuggestedWorkSlot {
  start: string
  end: string
  reason: string
}

interface Span { start: number; end: number }
interface Busy extends Span { owner?: string }
interface Job { task: Task; duration: number; earliest: number; due: number; score: number }
interface Placement extends Span { job: Job }

const minute = 60_000
const step = 30 * minute
const dayLength = 14 * 60 * minute
const horizon = 14

function courseTime(input: string) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(input)
  return match ? (+match[1] * 60 + +match[2] - 8 * 60) * minute : NaN
}

// Advance only by whole grid cells, using the local opening as the anchor.
// All busy intervals are half-open so back-to-back activities are allowed.
function allocate(job: Job, days: Span[], busy: Busy[], placed: Placement[]): Placement | undefined {
  for (const day of days) {
    const latest = Math.min(job.due, day.end) - job.duration
    const align = (value: number) => day.start + Math.ceil((value - day.start) / step) * step
    let start = align(Math.max(day.start, job.earliest))
    while (start <= latest) {
      const end = start + job.duration
      const overlaps = (span: Span) => start < span.end && end > span.start
      const conflict = busy.find(span => span.owner !== job.task.id && overlaps(span)) ?? placed.find(overlaps)
      if (!conflict) return { job, start, end }
      start = align(conflict.end)
    }
  }
}

/** A read-only suggestion for the next two local weeks. No work is written
 * to the user's calendar, and a suggested prerequisite is not completed work. */
export function findSuggestedWorkSlots(
  tasks: Task[], courseBlocks: CourseBlock[], events: Event[] = [], now = new Date(),
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_WORKSPACE_TIMEZONE, limit = 3,
): Array<{ task: Task; slot: SuggestedWorkSlot }> {
  if (!tasks.length || !Number.isSafeInteger(limit) || limit < 1 || !Number.isFinite(now.getTime()) || !isValidTimeZone(timeZone)) return []
  const cache = new Map<string, number>()
  // A date-only deadline is useful for scheduling on earlier days. Use the
  // opening as a search boundary, never as a time to display or write back.
  function instant(value?: string | null, edge = '08:00') {
    if (!value || !isDateOnly(value.slice(0, 10)) || /^(?:1900-01-01|1970-01-01|9999-12-31)/u.test(value)) return NaN
    const key = isDateOnly(value) ? value + 'T' + edge : value
    if (!cache.has(key)) cache.set(key, parseBusinessDateTime(key, timeZone)?.getTime() ?? NaN)
    return cache.get(key)!
  }

  const busy: Busy[] = []
  const jobs: Job[] = []
  const ids = new Set(tasks.map(task => task.id))
  const completed = new Set(tasks.filter(t => t.status === '已完成').map(t => t.id))
  for (const task of tasks) {
    if (task.status === '已完成' || !Number.isInteger(task.estimatedMinutes) || task.estimatedMinutes <= 0) continue
    const duration = Math.max(30, task.estimatedMinutes) * minute
    if (duration > dayLength) continue
    const planned = task.plannedStart ? instant(task.plannedStart) : now.getTime()
    if (task.plannedStart && !isDateOnly(task.plannedStart) && planned + duration > now.getTime()) {
      busy.push({ start: planned, end: planned + duration, owner: task.id })
    }
    const due = instant(task.deadline)
    const earliest = Math.max(planned, now.getTime())
    const dependencies = task.dependencyIds?.length ? task.dependencyIds : task.dependencies.filter(id => ids.has(id))
    if (!(earliest + duration <= due) || dependencies.some(id => !completed.has(id))) continue

    // Normalize wall-clock inputs before reusing the Today priority rules.
    const normalized = (field?: string) => Number.isFinite(instant(field)) ? new Date(instant(field)).toISOString() : undefined
    const priority = calculateTaskPriority({
      ...task, deadline: new Date(due).toISOString(),
      pinnedUntil: normalized(task.pinnedUntil), snoozedUntil: normalized(task.snoozedUntil),
    }, [], now)
    if (!priority.isSnoozed || priority.isPinned) jobs.push({ task, duration, earliest, due, score: priority.score })
  }
  if (!jobs.length) return []

  // Resolve each day's local window independently, including after DST changes.
  const today = instantToWallClock(now, timeZone).toISOString().slice(0, 10)
  const days: Span[] = []
  const through = jobs.reduce((max, job) => Math.max(max, job.due), 0)
  for (let d = 0; d < horizon; d++) {
    const date = addDateOnlyDays(today, d)
    const start = instant(date), end = instant(date, '22:00')
    if (start >= through) break
    if (end <= now.getTime() || end - start !== dayLength) continue
    const weekday = new Date(date).getUTCDay() || 7
    days.push({ start, end })
    for (const block of courseBlocks) {
      if (block.weekday !== weekday) continue
      const from = courseTime(block.startTime), to = courseTime(block.endTime)
      if (from < to) busy.push({ start: start + from, end: start + to })
    }
  }
  const unknownEnd = new Set<string>()
  for (const event of events) {
    if (event.needsConfirmation || !event.startAt) continue
    const start = instant(event.startAt)
    if (!Number.isFinite(start)) continue
    const end = instant(event.endAt, '22:00')
    if (end > start) busy.push({ start, end })
    else if (isDateOnly(event.startAt)) busy.push({ start, end: instant(event.startAt, '22:00') })
    else {
      // Only a start is known. Exclude that instant, without inventing a duration.
      busy.push({ start, end: start + 1 })
      unknownEnd.add(instantToWallClock(new Date(start), timeZone).toISOString().slice(0, 10))
    }
  }

  let placed: Placement[] = []
  for (const job of jobs.sort((a, b) => b.score - a.score || a.due - b.due)) {
    const slot = allocate(job, days, busy, placed)
    if (slot) placed.push(slot)
    // An urgent short task can fit before higher priority but flexible work.
    // Retry just the small visible batch, without dropping any chosen task.
    else if (placed.length < 3 && placed.some(p => p.job.due > job.due)) {
      const retry: Placement[] = []
      const batch = [...placed.map(p => p.job), job].sort((a, b) => a.due - b.due)
      for (const entry of batch) {
        const alternative = allocate(entry, days, busy, retry)
        if (!alternative) break
        retry.push(alternative)
      }
      if (retry.length === batch.length) placed = retry
    }
    if (placed.length >= limit) break
  }
  return placed.sort((a, b) => a.start - b.start).map(({ job: { task }, start, end }) => {
    const notes = []
    if (courseBlocks.length) notes.push('已避开课程时段')
    if (isDateOnly(task.deadline)) notes.push('截止时刻未注明，提前安排')
    if (!task.dependencyIds?.length && task.dependencies.some(id => !ids.has(id))) notes.push('请核对前置事项')
    if (unknownEnd.size && unknownEnd.has(instantToWallClock(new Date(start), timeZone).toISOString().slice(0, 10))) notes.push('当天有活动只注明了开始时刻，请核对结束时间')
    else notes.push('请核对其他安排')
    return { task, slot: { start: new Date(start).toISOString(), end: new Date(end).toISOString(), reason: notes.join('，') } }
  })
}

export function findSuggestedWorkSlot(
  task: Task, courseBlocks: CourseBlock[], now = new Date(), timeZone = DEFAULT_WORKSPACE_TIMEZONE,
): SuggestedWorkSlot | null {
  return findSuggestedWorkSlots([task], courseBlocks, [], now, timeZone, 1)[0]?.slot ?? null
}
