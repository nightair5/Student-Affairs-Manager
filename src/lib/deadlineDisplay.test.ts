import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { TaskCard } from '../components/TaskCard'
import { demoTasks } from '../data/demo'
import { calculateTaskPriority, formatDeadline, formatDeadlineDistance } from './taskLogic'

const now = new Date(2026, 11, 29, 15, 15)
const task = (deadline: string) => ({
  ...demoTasks[0], deadline, priority: '中' as const, riskFlags: [], materials: [], dependencies: [],
  status: '待开始' as const, estimatedMinutes: 30, pinnedUntil: undefined, snoozedUntil: undefined,
})

describe('calendar days on task cards', () => {
  it.each(['08:40', '11:30', '17:20', '23:59'])('uses one cross-year calendar offset at %s', time => {
    const due = '2027-01-31T' + time
    expect(formatDeadlineDistance(due, now)).toBe('33 天后截止')
    expect(calculateTaskPriority(task(due), [], now).score).toBe(20)
  })
  it.each(['2027-01-31', '2027-01-31T17:20', '2025-12-30T12:15'])('shows a different year in card and detail for %s', due => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(now)
      expect(formatDeadline(due)).toContain(due.slice(0, 4) + '年')
      const html = renderToStaticMarkup(createElement(TaskCard, { task: task(due), onOpen: vi.fn() }))
      expect(html).toContain(due.slice(0, 4) + '年')
    } finally { vi.useRealTimers() }
  })
  it.each([
    ['2026-03-08T23:59', new Date(2026, 2, 6, 8), '2 天后截止'],
    ['2026-11-02T18:00', new Date(2026, 9, 31, 16), '2 天后截止'],
    ['2028-03-01T22:00', new Date(2028, 1, 28, 12), '2 天后截止'],
    ['2026-12-31', now, '2 天后截止'],
    ['2026-12-30T16:00', now, '明天截止'],
    ['2026-12-27T09:00', now, '已逾期 2 天'],
    ['2026-12-29T15:15', now, '现在截止'],
    ['2026-12-29T16:15', now, '1 小时后截止'],
    ['2026-12-29T16:16', now, '1 小时 1 分钟后截止'],
    ['2026-12-29T14:46', now, '已逾期 29 分钟'],
    ['2026-12-29T15:45', now, '30 分钟后截止'],
  ] as const)('compares civil days or reports sub-day time for %s', (due, at, expected) => {
    expect(formatDeadlineDistance(due, at)).toBe(expected)
  })
  it.each([[24, 85], [24.01, 60], [72, 60], [72.01, 35], [168, 35], [168.01, 20]])('keeps elapsed-hour scoring at %s hours', (hours, score) => {
    const date = new Date(now.getTime() + hours * 3600000)
    expect(calculateTaskPriority(task(date.toISOString()), [], now).score).toBe(score)
  })
})

describe('material names alongside progress', () => {
  it('surfaces an attachment with a different name from the task', () => {
    const row = { ...task('2026-12-30T16:00'), title: '制作展板', materials: [
      { id: 'm1', name: '展板', done: false },
      { id: 'm2', name: '授权书', done: false },
      { id: 'm3', name: '备查照片', status: 'not_required' as const, done: false },
      { id: 'm4', name: '纸质说明', status: 'verified' as const, done: true },
    ] }
    const render = () => renderToStaticMarkup(createElement(TaskCard, { task: row, now, onOpen: vi.fn() }))
    expect(render()).toContain('授权书')
    expect(render()).not.toContain('备查照片')
    expect(render()).not.toContain('纸质说明')
    row.materials[1].done = true
    expect(render()).not.toContain('授权书')
  })
})
