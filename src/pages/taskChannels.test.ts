import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Task } from '../types'
import { CalendarPage } from './CalendarPage'
import { DashboardPage } from './DashboardPage'
import { TasksPage } from './TasksPage'

const now = new Date()
const day = new Date(now.getTime() + 86400000).toISOString()
const channelsByMaterial = new Map([['report-b', '学院办公室'], ['report-a', '教务系统'], ['other', '不可串用']])
function report(id: string): Task {
  return {
    id, title: '交实践报告', category: '课程', status: '待开始', deadline: day, estimatedMinutes: 45,
    nextAction: '提交实践报告', description: '原地址另见通知', priority: '高', riskFlags: [],
    materials: [{ name: '实践报告', id: 'report-' + id, done: false }],
    dependencies: [], reminders: [], sourceIds: [], priorityReason: '已确认',
    createdAt: now.toISOString(), updatedAt: now.toISOString(), history: [],
  }
}

function lists(page: 'home' | 'tasks', tasks: Task[], channels?: ReadonlyMap<string, string>) {
  const noop = vi.fn()
  const common = { tasks, projects: [], onOpenTask: noop, onCompleteTask: noop, channelsByMaterial: channels }
  const home: ComponentProps<typeof DashboardPage> = {
    ...common, pendingReviewCount: 0, onQuickCapture: vi.fn(), onOpenIntake: noop, onShowTasks: noop,
    onStartTask: noop, onSnoozeTask: noop, onTogglePinTask: noop, onShowInbox: noop, smartExtractionStatus: 'unavailable',
  }
  const html = page === 'home' ? renderToStaticMarkup(createElement(DashboardPage, home))
    : renderToStaticMarkup(createElement(TasksPage, common))
  return [...html.matchAll(/<article class="task-card[^"]*"[^>]*>([\s\S]*?)<\/article>/gu)].map(match => match[1])
}

describe('已确认渠道按材料标识读回', () => {
  it.each(['home', 'tasks'] as const)('同名、同时两项在 %s 可以分别识别，查看和完成共用说明', page => {
    const tasks = [report('a'), report('b')]
    const before = structuredClone(tasks)
    const cards = lists(page, tasks, channelsByMaterial)
    expect(cards).toHaveLength(2)
    for (const [index, site] of ['教务系统', '学院办公室'].entries()) {
      const row = cards[index]
      expect(row).toContain('提交至' + site)
      expect(row).not.toContain(index ? '教务系统' : '学院办公室')
      const id = row.match(/aria-describedby="([^"]+)"/u)?.[1]
      expect(id).toBeTruthy()
      expect(row).toContain('id="' + id + '"')
      expect(row.match(/<button[^>]+>/gu)?.filter(button => button.includes('aria-describedby="' + id + '"'))
        .filter(button => /task-detail-button|complete-button/u.test(button))).toHaveLength(2)
    }
    expect(tasks).toEqual(before)
  })
  it('没有渠道的旧材料、用户新增材料不借用同名记录', () => {
    const old = report('other-id')
    for (const map of [undefined, channelsByMaterial]) {
      const [row] = lists('tasks', [old], map)
      expect(row).not.toMatch(/提交至|交至|不可串用|aria-describedby/u)
    }
  })
  it('部分材料有渠道时只指明该材料，改名后仍按原 ID 展示', () => {
    const t = report('a')
    t.materials[0].name = '报告终稿'
    t.materials.push({ id: 'extra', name: '考勤表', done: false })
    const [row] = lists('tasks', [t], channelsByMaterial)
    expect(row).toContain('报告终稿交至教务系统')
    expect(row).not.toContain('考勤表交至')
  })
  it('同一任务内的不同材料也各自保留去向', () => {
    const t = report('a')
    t.materials.push({ id: 'report-b', name: '申请表', done: false })
    const [row] = lists('tasks', [t], channelsByMaterial)
    expect(row).toContain('实践报告交至教务系统')
    expect(row).toContain('申请表交至学院办公室')
  })
  it('日历只在日期详情列出渠道，月历格保持精简', () => {
    const props = { tasks: [report('a'), report('b')], courseBlocks: [], channelsByMaterial, onOpenTask: vi.fn(),
      onAddCourseBlock: vi.fn(), onRemoveCourseBlock: vi.fn() }
    const html = renderToStaticMarkup(createElement(CalendarPage, props))
    const [month, tail] = html.split('<aside class="calendar-agenda">')
    expect(month).not.toMatch(/学院办公室|教务系统/u)
    const agenda = tail.split('</aside>')[0]
    expect(agenda).toContain('提交至教务系统')
    expect(agenda).toContain('提交至学院办公室')
  })
})
