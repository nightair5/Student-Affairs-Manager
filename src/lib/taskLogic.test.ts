import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { TaskCard } from '../components/TaskCard'
import { demoTasks } from '../data/demo'
import { DashboardPage } from '../pages/DashboardPage'
import type { Task } from '../types'
import {
  calculateTaskPriority,
  formatDeadline,
  formatDeadlineDistance,
  formatDuration,
  getFocusTasks,
  getMaterialProgress,
  getTaskScore,
} from './taskLogic'

describe('deadline precision on today and task cards', () => {
  const task = (deadline: string): Task => ({
    ...demoTasks[0], deadline, status: '待开始', riskFlags: [], dependencies: [], materials: [],
  })

  it('reports high priority without attributing a suggested value to the user', () => {
    const item: Task = { ...task('2026-03-08'), priority: '高', manualPriority: undefined }
    const reasons = calculateTaskPriority(item, [item], new Date(2026, 1, 2)).reasons
    expect(reasons).toContain('当前为高优先级')
    expect(reasons).not.toContain('你设为高优先级')
    expect(reasons).not.toContain('包含你的手动排序调整')
  })

  it('only considers an untimed date overdue after its local calendar day', () => {
    const item = task('2026-03-08')
    for (const now of [new Date(2026, 2, 8, 0, 1), new Date(2026, 2, 8, 23, 59)]) {
      expect(calculateTaskPriority(item, [item], now).risks).toEqual(['紧急'])
      expect(formatDeadlineDistance(item.deadline, now)).toBe('今天截止')
    }
    const next = new Date(2026, 2, 9, 0, 0)
    expect(calculateTaskPriority(item, [item], next).risks).toEqual(['已逾期'])
    expect(formatDeadlineDistance(item.deadline, next)).toBe('已逾期 1 天')
    expect(formatDeadlineDistance(item.deadline, new Date(2026, 2, 7, 23, 59))).toBe('明天截止')
    expect(formatDeadline(item.deadline)).toContain('3月8日周日')
    expect(formatDeadline(item.deadline)).not.toMatch(/\d+:\d+/u)
  })

  it('preserves explicit midnight and displays offset times in the browser clock', () => {
    const now = new Date(2026, 2, 8, 2, 0)
    const item = task('2026-03-08T00:00')
    expect(formatDeadline(item.deadline)).toContain('00:00')
    expect(calculateTaskPriority(item, [item], now).risks).toEqual(['已逾期'])
    expect(calculateTaskPriority(item, [item], now).reasons[0]).toBe('已逾期 2 小时')
    expect(formatDeadline(new Date(2026, 2, 8, 23, 30).toISOString())).toContain('23:30')
  })

  it.each(['', '2026-02-30', '2026-04-31T12:00'])('keeps absent or impossible deadline %s unconfirmed', (deadline) => {
    expect(calculateTaskPriority(task(deadline)).risks).toEqual(['待确认'])
    expect(formatDeadline(deadline)).toBe('时间待确认')
    expect(formatDeadlineDistance(deadline)).toBe('日期待确认')
  })

  it('renders today without an invented clock and suppresses overdue language for completed tasks', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(2026, 2, 8, 13))
      const html = renderToStaticMarkup(createElement(DashboardPage, {
        tasks: [task('2026-03-08')], projects: [], pendingReviewCount: 0, smartExtractionStatus: 'unavailable',
        onQuickCapture: vi.fn(), onOpenIntake: vi.fn(), onOpenTask: vi.fn(), onCompleteTask: vi.fn(),
        onStartTask: vi.fn(), onSnoozeTask: vi.fn(), onTogglePinTask: vi.fn(), onShowTasks: vi.fn(), onShowInbox: vi.fn(),
      }))
      expect(html).toContain('3月8日')
      expect(html).toContain('未注明时刻')
      expect(html).toContain('今天截止')
      expect(html).toContain('不会上传通知正文')
      expect(html).not.toContain('发送给 DeepSeek')
      expect(html).not.toMatch(/已逾期|\d+:\d+/u)
      const completed = renderToStaticMarkup(createElement(TaskCard, {
        task: { ...task('2026-03-07T10:00'), status: '已完成' }, onOpen: vi.fn(),
      }))
      expect(completed).not.toContain('已逾期')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('task prioritization', () => {
  const now = new Date('2026-07-31T09:00:00+08:00')

  it('keeps the focus list to at most three active tasks', () => {
    const result = getFocusTasks(demoTasks, now)
    expect(result).toHaveLength(3)
    expect(result.every((task) => task.status !== '已完成')).toBe(true)
  })

  it('raises the score of urgent tasks', () => {
    const urgent = demoTasks.find((task) => task.riskFlags.includes('紧急'))!
    const lowRisk = demoTasks.find((task) => task.riskFlags.length === 0)!
    expect(getTaskScore(urgent, now)).toBeGreaterThan(
      getTaskScore(lowRisk, now),
    )
  })

  it('explains material, dependency, pin, and snooze decisions', () => {
    const dependency = { ...demoTasks[1], id: 'dependency', status: '待开始' as const }
    const task = {
      ...demoTasks[0],
      dependencyIds: [dependency.id],
      pinnedUntil: '2026-08-02T09:00:00+08:00',
      snoozedUntil: '2026-08-01T09:00:00+08:00',
    }
    const result = calculateTaskPriority(task, [task, dependency], now)
    expect(result.isPinned).toBe(true)
    expect(result.isSnoozed).toBe(true)
    expect(result.risks).toEqual(expect.arrayContaining(['缺材料', '有依赖']))
    expect(result.reasons.join('；')).toContain('你已置顶')
    expect(result.reasons.join('；')).toContain('前置事项')
  })

  it('keeps snoozed tasks out of focus unless pinned', () => {
    const snoozed = { ...demoTasks[1], snoozedUntil: '2026-08-01T09:00:00+08:00' }
    expect(getFocusTasks([snoozed], now)).toHaveLength(0)
    expect(getFocusTasks([{ ...snoozed, pinnedUntil: '2026-08-02T09:00:00+08:00' }], now)).toHaveLength(1)
  })

  it('spreads focus across projects and does not lead with blocked work when ready work exists', () => {
    const dependency = { ...demoTasks[0], id: 'dependency-ready', projectId: 'project-a', status: '待开始' as const }
    const blocked = { ...demoTasks[0], id: 'blocked', projectId: 'project-a', dependencyIds: [dependency.id], deadline: '2026-07-31T10:00:00+08:00' }
    const sameProject = { ...demoTasks[1], id: 'same-project', projectId: 'project-a', deadline: '2026-07-31T11:00:00+08:00' }
    const otherProject = { ...demoTasks[2], id: 'other-project', projectId: 'project-b', deadline: '2026-08-01T10:00:00+08:00' }
    const result = getFocusTasks([blocked, dependency, sameProject, otherProject], now, 3)
    expect(result[0].id).not.toBe('blocked')
    expect(new Set(result.map((task) => task.projectId))).toEqual(new Set(['project-a', 'project-b']))
  })
})

describe('task presentation helpers', () => {
  it('formats minutes in human language', () => {
    expect(formatDuration(45)).toBe('45 分钟')
    expect(formatDuration(120)).toBe('2 小时')
    expect(formatDuration(150)).toBe('2 小时 30 分钟')
  })

  it('calculates material completion', () => {
    expect(getMaterialProgress(demoTasks[0])).toEqual({ done: 1, total: 3 })
  })
})
