import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { demoTasks } from '../data/demo'
import { buildActionTimeline, type Preparations } from '../lib/actionTimeline'
import { CalendarPage } from '../pages/CalendarPage'
import type { Event, Task } from '../types'
import { ActionTimeline } from './ActionTimeline'

const today = new Date(2027, 0, 1, 8)
const tomorrow = '2027-01-02'
const later = '2027-01-03T16:00'
const callbacks = {
  onOpenTask: vi.fn(), onCalendar: vi.fn(), onRemoveEvent: vi.fn(), onCompleteTask: vi.fn(),
  onStartTask: vi.fn(), onSnoozeTask: vi.fn(), onTogglePinTask: vi.fn(), onShowTasks: vi.fn(),
}

function task(id: string, deadline: string, data: Partial<Task> = {}): Task {
  return {
    ...demoTasks[0], id, title: id, deadline, projectId: undefined, riskFlags: [],
    status: '待开始', materials: [], dependencies: [], dependencyIds: [], nextAction: '准备材料', ...data,
  }
}

function event(id: string, startAt: string | null, endAt: string | null = null): Event {
  return {
    id, title: id, startAt, endAt, needsConfirmation: false, description: '', evidenceIds: [],
    location: '到校园报告厅', createdAt: '', updatedAt: '',
  }
}

function render(tasks: Task[], events: Event[], preparations: Preparations = new Map(), busy = false) {
  return renderToStaticMarkup(<ActionTimeline {...callbacks} tasks={tasks} projects={[]} busy={busy}
    events={events} preparations={preparations} channelsByMaterial={new Map([['m1', '报名系统']])} />)
}

describe('首页日程时间轴', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(today) })
  afterEach(() => vi.useRealTimers())

  it('合并活动和待办按日、时刻排序，保留无时刻、无日期与稍后', () => {
    const tasks = [
      task('无截止', ''), task('提交表格', tomorrow), task('完成调研', tomorrow + 'T10:00'),
      task('稍后', '2027-01-01', { snoozedUntil: later }), task('旧待办', '2026-12-30'),
      task('已处理', tomorrow, { status: '已完成' }), task('依赖', tomorrow, { dependencyIds: ['提交表格'] }),
    ]
    const events = [event('上午开会', tomorrow + 'T09:00'), event('下午上课', tomorrow + 'T13:00')]
    const groups = buildActionTimeline(tasks, events, new Map(), today)
    expect(groups.map(group => group.key)).toEqual(['2026-12-30', tomorrow, 'undated', 'later'])
    expect(groups[1].items.map(item => item.kind === 'task' ? item.task.id : item.event.id))
      .toEqual(['上午开会', '完成调研', '下午上课', '提交表格'])
    const html = render(tasks, events)
    expect(html).not.toContain('已处理')
    for (const text of ['待安排', '稍后再做', '等待前置事项', '已逾期', '未注明时刻', '开始', '置顶', '标记完成']) {
      expect(html).toContain(text)
    }
    expect(html.match(/data-state="focus"/gu)).toHaveLength(3)
  })

  it('以最早待办日展示同一活动，单独保留活动时间、提交去向、完成进度和须知', () => {
    const tasks = [
      task('报名', tomorrow, { materials: [{ id: 'm1', name: '回执', done: false }] }),
      task('领取材料', '2026-12-30', { status: '已完成' }),
    ]
    const events = [event('职业讲座', later, '2027-01-03T17:30')]
    const prep = new Map([['职业讲座', { taskIds: ['领取材料', '报名', '报名'], notes: ['提前签到', '提前签到'] }]])
    const before = structuredClone({ tasks, events, prep })
    expect(buildActionTimeline(tasks, events, prep, today).map(g => g.key)).toEqual([tomorrow])
    const html = render(tasks, events, prep)
    for (const text of ['需要准备', '参加须知', '先准备', '已完成 1/2', '提交至报名系统', '校园报告厅',
      '删除活动 职业讲座', '在日历查看 职业讲座', '1月3日', '16:00 – 17:30', '三天内']) {
      expect(html).toContain(text)
    }
    expect(html.match(/data-task-id="报名"/gu)).toHaveLength(1)
    expect(html.match(/提前签到/gu)).toHaveLength(1)
    expect(html.match(/class="complete-button"/gu)).toHaveLength(1)
    expect(html).not.toContain('已逾期')
    expect({ tasks, events, prep }).toEqual(before)
    const done = render(tasks.map(t => ({ ...t, status: '已完成' })), events, prep)
    expect(done).toContain('已完成 2/2')
    expect(done).not.toContain('先准备')
    expect(done).not.toContain('class="complete-button"')
  })

  it('只有待核对原文时两处都显示准备区，原文不重复作为须知或计入任务完成数', () => {
    const events = [event('讲座', tomorrow + 'T10:00')]
    const text = '请携带学生证'
    const prep = new Map([['讲座', { taskIds: [], notes: [], pendingInstructions: [text] }]])
    const calendar = renderToStaticMarkup(<CalendarPage initialDay={tomorrow} tasks={[]} events={events}
      courseBlocks={[]} preparations={prep} eventNotes={new Map([['讲座', text]])}
      onOpenTask={vi.fn()} onAddCourseBlock={vi.fn()} onRemoveCourseBlock={vi.fn()} />)
    for (const html of [render([], events, prep), calendar]) {
      expect(html).toContain('需要准备')
      expect(html.replace(/<[^>]+>/gu, '')).toContain('待核对 · ' + text)
      expect(html.match(/请携带学生证/gu)).toHaveLength(1)
      expect(html).not.toMatch(/参加须知|原文提醒|标记完成|已完成 \d+\//u)
    }
    const mixed = new Map([['讲座', { taskIds: ['报名'], notes: [text, '提前签到'], pendingInstructions: [text, text] }]])
    const html = render([task('报名', tomorrow, { status: '已完成' })], events, mixed)
    expect(html).toContain('已完成 1/1')
    expect(html).toContain('提前签到')
    expect(html.match(/请携带学生证/gu)).toHaveLength(1)
    expect(html).toContain('data-pending="true"')
  })

  it('已删、未确认和过去活动的待办均可独立找到，日期不明时也不生成假时间', () => {
    const tasks = [task('报到', '2027-01-01')]
    const prep = new Map([['会议', { taskIds: ['报到'], notes: [] }]])
    for (const events of [[], [{ ...event('会议', later), needsConfirmation: true }], [event('会议', '2026-12-29')]]) {
      const html = render(tasks, events, prep)
      expect(html).toContain('data-task-id="报到"')
      expect(html).toContain('今天截止')
      expect(html).not.toMatch(/需要准备|\d+:\d+/u)
    }
    const draft = render([], [event('会议', null)])
    expect(draft).toContain('未注明日期')
    expect(draft).not.toContain('看日历')
    expect(render([], [])).toContain('暂无需要处理的日程')
  })

  it('过去的活动折叠，跨日按今天展示，午夜结束不计入新一天，保存时不能重复删除', () => {
    const events = [
      event('通宵自习', '2026-12-31T21:00', '2027-01-01T09:00'),
      event('跨年', '2026-12-31T22:00', '2027-01-01T00:00'),
    ]
    const groups = buildActionTimeline([], events, new Map(), today)
    expect(groups.map(g => g.key)).toEqual(['2027-01-01', 'past'])
    const html = render([], events, undefined, true)
    expect(html).toContain('跨日活动')
    expect(html).toContain('过去的活动 · 1 项')
    expect(html.match(/<button[^>]*class="tl-delete"[^>]*disabled/gu)).toHaveLength(2)
  })
})
