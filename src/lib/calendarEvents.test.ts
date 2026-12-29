import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CalendarPage } from '../pages/CalendarPage'
import type { Event, Task } from '../types'
import { buildCalendarAgenda, summarizeAgendaDay } from './calendarEvents'

const view = workspaceV8ToLegacyView(createGoldenWorkspaceV8())
const event = (startAt: string | null, endAt: string | null = null): Event => ({ ...view.events[0], startAt, endAt })
const task = (deadline: string): Task => ({ ...view.tasks[0], deadline, status: '待开始', riskFlags: ['紧急'] })
const zone = 'Asia/Shanghai'

describe('confirmed calendar events', () => {
  it('keeps the confirmed v8 event visible even without any task on its date', () => {
    const date = '2026-09-02'
    const { byDate } = buildCalendarAgenda([], view.events, [date], zone)
    const entries = byDate.get(date)!
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      kind: 'event', event: { title: '参加现场答辩', location: '校内会议室' }, start: { time: '14:00' },
    })
    expect(summarizeAgendaDay(entries, date)).toMatchObject({
      total: 1, active: 1, timeLabel: '14:00', headline: '参加现场答辩', compactHeadline: '参加现场',
    })
  })

  it('retains the full agenda while showing one headline and counting task risks only', () => {
    const date = '2026-09-02'
    const tasks = Array.from({ length: 7 }, (_, index) => ({ ...task(date + 'T17:00'), id: String(index) }))
    tasks[0].status = '已完成'
    tasks[0].deadline = date + 'T09:00'
    const { byDate } = buildCalendarAgenda(tasks, view.events, [date], zone)
    const entries = byDate.get(date)!
    expect(entries).toHaveLength(8)
    expect(entries.slice(0, 3).map(item => item.kind)).toEqual(['task', 'event', 'task'])
    expect(summarizeAgendaDay(entries, date, tasks, new Date(2026, 8, 2, 8))).toMatchObject({
      total: 8, active: 7, completed: 1, riskCount: 6, compactHeadline: '参加现场', timeLabel: '14:00',
    })
  })

  it('shows an overnight event on both days without creating a second event', () => {
    const days = ['2026-12-31', '2027-01-01', '2027-01-02']
    const overnight = event('2026-12-31T23:30:00+08:00', '2027-01-01T01:00:00+08:00')
    const { byDate, entries } = buildCalendarAgenda([], [overnight], days, zone)
    expect(entries).toHaveLength(1)
    expect(byDate.get(days[0])?.[0]).toBe(byDate.get(days[1])?.[0])
    expect(byDate.has(days[2])).toBe(false)
    expect(summarizeAgendaDay(byDate.get(days[0])!, days[0])?.timeLabel).toBe('23:30')
    expect(summarizeAgendaDay(byDate.get(days[1])!, days[1])?.timeLabel).toBe('至01:00')
  })

  it('uses the live task risk instead of a stale overdue flag after editing a date', () => {
    const future = { ...task('2026-09-25'), materials: [], dependencies: [], dependencyIds: [], riskFlags: ['已逾期' as const] }
    const overdue = { ...future, id: 'overdue', deadline: '2026-08-31', riskFlags: [] }
    const tasks = [future, overdue]
    const now = new Date(2026, 8, 2, 15)
    const { byDate } = buildCalendarAgenda(tasks, [], tasks.map(item => item.deadline), zone)
    expect(summarizeAgendaDay(byDate.get(future.deadline)!, future.deadline, tasks, now)?.riskCount).toBe(0)
    expect(summarizeAgendaDay(byDate.get(overdue.deadline)!, overdue.deadline, tasks, now)?.riskCount).toBe(1)
  })

  it('does not turn a midnight endpoint into an extra day or expand a long range outside the grid', () => {
    const { byDate } = buildCalendarAgenda([], [event('2025-11-30T14:00', '2027-01-02T00:00')], ['2027-01-01', '2027-01-02'], zone)
    expect([...byDate.keys()]).toEqual(['2027-01-01'])
    expect(summarizeAgendaDay(byDate.get('2027-01-01')!, '2027-01-01')?.timeLabel).toBe('跨日')
  })

  it('projects offsets into the display zone while preserving date-only tasks and events as dates', () => {
    const days = ['2026-09-02', '2026-09-03']
    const events = [event('2026-09-02T17:30:00Z'), event('2026-09-02')]
    const { byDate } = buildCalendarAgenda([task('2026-09-02')], events, days, zone)
    expect(byDate.get(days[0])?.map(entry => entry.start.time)).toEqual([null, null])
    expect(summarizeAgendaDay(byDate.get(days[0])!, days[0])?.timeLabel).toBe('仅日期')
    expect(byDate.get(days[1])?.[0].start.time).toBe('01:30')
    const western = buildCalendarAgenda([task('2026-09-02')], events, days, 'America/Los_Angeles')
    expect(western.byDate.get(days[0])?.map(entry => entry.start.time)).toEqual(['10:30', null, null])
  })

  it('skips missing, invalid and unconfirmed starts instead of manufacturing a date', () => {
    const { entries } = buildCalendarAgenda([task('')], [
      event(null), event('2026-02-30'), event('2026-02-30T12:00:00+08:00'),
      { ...event('2026-09-02T14:00'), needsConfirmation: true },
    ], ['2026-09-02'], zone)
    expect(entries).toEqual([])
    expect(summarizeAgendaDay([], '2026-09-02')).toBeNull()
  })

  it('renders the event on both calendar cells and keeps it visible after five earlier tasks', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(2026, 8, 2, 12))
      const tasks = Array.from({ length: 6 }, (_, index) => ({
        ...task('2026-09-02T09:00'), id: String(index), status: '已完成' as const,
      }))
      const html = renderToStaticMarkup(createElement(CalendarPage, {
        tasks, events: [event('2026-09-02T23:30', '2026-09-03T01:00')], courseBlocks: [],
        onOpenTask: vi.fn(), onAddCourseBlock: vi.fn(), onRemoveCourseBlock: vi.fn(),
      }))
      expect(html.match(/class="calendar-day [^"]*has-event/gu)).toHaveLength(2)
      const agenda = html.slice(html.indexOf('<aside'))
      expect(agenda.match(/class="agenda-item"/gu)).toHaveLength(7)
      expect(agenda).toContain('参加现场答辩')
      expect(agenda).toContain('校内会议室')
      expect(agenda).toContain('23:30')
      expect(agenda).toContain('01:00')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('calendar work suggestions with the local clock', () => {
  function schedule(options: { fixed?: boolean; postponed?: boolean; occupied?: boolean } = {}) {
    const tasks = ['初赛', '决赛'].map((stage, i) => ({
      ...task('2026-09-02T18:00'), id: stage, title: '提交报名表',
      estimatedMinutes: 30, dependencyIds: [], dependencies: [], plannedStart: undefined,
      pinnedUntil: undefined, snoozedUntil: i === 1 && options.postponed ? '2026-09-03T18:00' : undefined,
    }))
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(2026, 8, 2, 13, 30, 2))
      const html = renderToStaticMarkup(createElement(CalendarPage, {
        tasks, stageLabels: new Map(tasks.map(t => [t.id, t.id])),
        events: options.occupied ? [event('2026-09-02T14:30', '2026-09-02T15:30')] : [],
        courseBlocks: options.fixed ? [{ id: 'class', title: '测试课程', weekday: 3,
          startTime: '14:00', endTime: '14:30', createdAt: new Date().toISOString() }] : [],
        onOpenTask: vi.fn(), onAddCourseBlock: vi.fn(), onRemoveCourseBlock: vi.fn(),
      }))
      return html.slice(html.indexOf('建议开工时段'))
    } finally { vi.useRealTimers() }
  }

  it('shows distinct intervals and the right round rather than the same or past starting minute', () => {
    const html = schedule()
    expect(html).toContain('初赛 · 提交报名表')
    expect(html).toContain('决赛 · 提交报名表')
    expect(html).toContain('14:00–14:30')
    expect(html).toContain('14:30–15:00')
    expect(html).not.toContain('13:30')
  })

  it('uses the next two slots after a class and a confirmed event', () => {
    const html = schedule({ fixed: true, occupied: true })
    expect(html).toContain('15:30–16:00')
    expect(html).toContain('16:00–16:30')
    expect(html).not.toContain('14:00–14:30')
  })

  it('does not fill a spare suggestion with a postponed task', () => {
    const html = schedule({ postponed: true })
    expect(html).toContain('初赛 · 提交报名表')
    expect(html).not.toContain('决赛 · 提交报名表')
  })
})
