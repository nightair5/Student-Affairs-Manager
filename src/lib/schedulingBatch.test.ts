import { describe, expect, it } from 'vitest'
import type { CourseBlock, Event, Task } from '../types'
import { findSuggestedWorkSlot, findSuggestedWorkSlots } from './scheduling'
import { instantToWallClock } from './timeSemantics'

const zone = 'Asia/Shanghai'
const now = new Date('2026-08-03T16:05:00+08:00')
const created = now.toISOString()

function work(id: string, patch: Partial<Task> = {}): Task {
  return {
    id, title: id, category: '比赛', status: '待开始', deadline: '2026-08-04T16:00', estimatedMinutes: 30,
    priority: '中', description: '', nextAction: '准备材料', dependencies: [], dependencyIds: [], materials: [],
    riskFlags: [], sourceIds: [], reminders: [], history: [], priorityReason: '', createdAt: created, updatedAt: created, ...patch,
  }
}

function activity(startAt: string | null, endAt: string | null, needsConfirmation = false): Event {
  return {
    id: 'event-' + startAt, title: '交流会', description: '', startAt, endAt, evidenceIds: [],
    needsConfirmation, createdAt: created, updatedAt: created,
  }
}

function course(startTime: string, endTime: string, weekday: CourseBlock['weekday'] = 1): CourseBlock {
  return { id: 'course-' + weekday, title: '专业课', startTime, endTime, weekday, createdAt: created }
}

function civil(rows: ReturnType<typeof findSuggestedWorkSlots>, timeZone = zone) {
  const local = (value: string) => instantToWallClock(new Date(value), timeZone).toISOString().slice(5, 16)
  return rows.map(({ task, slot }) => [task.id, local(slot.start), local(slot.end)])
}

describe('suggested working slots share one local calendar', () => {
  it('reserves one continuous interval per task even when their deadlines match', () => {
    const tasks = [work('初赛'), work('决赛'), work('单独报名', { estimatedMinutes: 5 })]
    const before = structuredClone(tasks)
    const rows = findSuggestedWorkSlots(tasks, [], [], now, zone)
    expect(civil(rows)).toEqual([
      ['初赛', '08-03T16:30', '08-03T17:00'],
      ['决赛', '08-03T17:00', '08-03T17:30'],
      ['单独报名', '08-03T17:30', '08-03T18:00'],
    ])
    expect(tasks).toEqual(before)
    expect(rows[0].task).toBe(tasks[0])
    expect(findSuggestedWorkSlot(tasks[0], [], now, zone)).toEqual(rows[0].slot)
  })

  it('uses the entire local interval and permits touching endpoints', () => {
    const tasks = [work('设计', { estimatedMinutes: 45 }), work('校对')]
    const courses = [course('16:40', '17:10'), course('19:00', '20:00')]
    const events = [
      activity('2026-08-03T09:10:00Z', '2026-08-03T09:45:00Z'),
      activity('2026-08-03T18:00', '2026-08-03T21:40', true),
    ]
    const saved = structuredClone({ courses, events })
    expect(civil(findSuggestedWorkSlots(tasks, courses, events, now, zone))).toEqual([
      ['设计', '08-03T18:00', '08-03T18:45'], ['校对', '08-03T20:00', '08-03T20:30'],
    ])
    expect({ courses, events }).toEqual(saved)
  })

  it('does not place a task across a confirmed overnight event, even on the next day', () => {
    const events = [activity('2026-08-03T16:40:00+08:00', '2026-08-04T09:10:00+08:00')]
    expect(civil(findSuggestedWorkSlots([work('写稿')], [course('09:30', '10:00', 2)], events, now, zone)))
      .toEqual([['写稿', '08-04T10:00', '08-04T10:30']])
  })

  it('keeps a date-only event on its civil day and never assumes an exact end for a lone start', () => {
    const events = [activity('2026-08-03', null), activity('2026-08-04T08:10', null)]
    const rows = findSuggestedWorkSlots([work('会后整理')], [], events, now, zone)
    expect(civil(rows)).toEqual([['会后整理', '08-04T08:30', '08-04T09:00']])
    expect(rows[0].slot.reason).toMatch(/结束.*核对|核对.*结束/u)
  })

  it('skips completed and postponed tasks, lets a pin override a snooze and respects user priority', () => {
    const future = '2026-08-03T11:00:00Z'
    const tasks = [
      work('已做', { status: '已完成' }), work('稍后', { snoozedUntil: future }), work('低', { priority: '低' }),
      work('置顶', { pinnedUntil: future, snoozedUntil: future, priority: '低' }),
      work('高', { priority: '高' }), work('手动优先', { manualPriority: 90 }),
    ]
    expect(findSuggestedWorkSlots(tasks, [], [], now, zone).map(row => row.task.id)).toEqual(['置顶', '手动优先', '高'])
    expect(findSuggestedWorkSlots(tasks, [], [], now, zone, 0)).toEqual([])
    expect(findSuggestedWorkSlots(tasks, [], [], now, zone, 9)).toHaveLength(4)
  })

  it('does not treat a suggested start as completion of a prerequisite', () => {
    const tasks = [
      work('缺少前置', { dependencyIds: ['缺失'] }), work('后续', { dependencyIds: ['前置'] }),
      work('前置'), work('另一个后续', { dependencyIds: ['已完成'] }), work('已完成', { status: '已完成' }),
      work('循环甲', { dependencyIds: ['循环乙'] }), work('循环乙', { dependencyIds: ['循环甲'] }),
    ]
    expect(findSuggestedWorkSlots(tasks, [], [], now, zone, 10).map(row => row.task.id)).toEqual(['前置', '另一个后续'])
  })

  it('honors future planned starts and reserves an existing plan for its owner', () => {
    const tasks = [work('自由', { priority: '高', estimatedMinutes: 60 }), work('已有安排', { plannedStart: '2026-08-03T17:00' })]
    const rows = findSuggestedWorkSlots(tasks, [], [], now, zone)
    expect(civil(rows).sort()).toEqual([['已有安排', '08-03T17:00', '08-03T17:30'], ['自由', '08-03T17:30', '08-03T18:30']].sort())
  })

  it('does not move the start before now when the current minute is on a boundary', () => {
    const at = (time: string) => findSuggestedWorkSlot(work('测试'), [], new Date('2026-08-03T' + time + '+08:00'), zone)?.start
    expect(at('16:30:00')).toBe('2026-08-03T08:30:00.000Z')
    expect(at('16:30:00.001')).toBe('2026-08-03T09:00:00.000Z')
    expect(at('16:30:01')).toBe('2026-08-03T09:00:00.000Z')
    expect(at('21:30:01')).toBe('2026-08-04T00:00:00.000Z')
  })

  it('checks the deadline again after advancing to the opening hour', () => {
    const morning = new Date('2026-08-03T06:20:00+08:00')
    expect(findSuggestedWorkSlot(work('不能赶上', { deadline: '2026-08-03T08:15' }), [], morning, zone)).toBeNull()
    expect(findSuggestedWorkSlot(work('刚好', { deadline: '2026-08-03T08:30' }), [], morning, zone)?.end)
      .toBe('2026-08-03T00:30:00.000Z')
  })

  it('preserves date-only deadlines and never assumes a clock on that day', () => {
    const tasks = [work('明日', { deadline: '2026-08-04' }), work('今天', { deadline: '2026-08-03' }), work('未定', { deadline: '' })]
    const rows = findSuggestedWorkSlots(tasks, [], [], now, zone)
    expect(civil(rows)).toEqual([['明日', '08-03T16:30', '08-03T17:00']])
    expect(rows[0].slot.reason).toContain('截止')
    expect(tasks[0].deadline).toBe('2026-08-04')
    expect(findSuggestedWorkSlots(tasks, [course('08:00', '22:00')], [], now, zone)).toEqual([])
  })

  it('does not manufacture a slot for bad dates, impossible durations, closed windows or elapsed deadlines', () => {
    const tasks = [
      work('已过期', { deadline: '2026-08-03T07:59:00Z' }), work('无效', { deadline: '2026-09-31T12:00:00Z' }),
      work('过长', { estimatedMinutes: 841 }), work('无效耗时', { estimatedMinutes: NaN }),
      work('已错过', { plannedStart: '2026-08-04T16:00' }),
    ]
    expect(findSuggestedWorkSlots(tasks, [], [], now, zone)).toEqual([])
    expect(findSuggestedWorkSlots([work('无效')], [], [], now, 'bad/zone')).toEqual([])
    expect(findSuggestedWorkSlots([work('无效')], [], [], new Date(NaN), zone)).toEqual([])
  })

  it('does not keep searching for distant deadlines or let unschedulable tasks fill the list', () => {
    const far = work('将来', { deadline: '2099-12-01T22:00' })
    const occupied = [activity('2026-08-03T08:00', '2026-08-17T08:00')]
    expect(findSuggestedWorkSlots([far], [], occupied, now, zone)).toEqual([])
    const tasks = [work('太晚', { deadline: '2026-08-03T16:40', manualPriority: 80 }), far]
    expect(findSuggestedWorkSlots(tasks, [], [], now, zone, 1).map(row => row.task.id)).toEqual(['将来'])
  })

  it('keeps work inside the local 08:00–22:00 window even across DST and a year boundary', () => {
    const us = 'America/New_York'
    const tasks = [work('春季', { deadline: '2026-03-08T10:00' })]
    const spring = findSuggestedWorkSlots(tasks, [], [], new Date('2026-03-08T01:15:00-05:00'), us)
    expect(spring[0].slot.start).toBe('2026-03-08T12:00:00.000Z')
    const schedule = (eventStart: string) => findSuggestedWorkSlots([work('跨年', { deadline: '2027-01-01T09:00' })], [],
      [activity(eventStart, '2027-01-01T08:15')], new Date('2026-12-31T18:20:00-05:00'), us)
    expect(civil(schedule('2026-12-31T19:00'), us)).toEqual([['跨年', '12-31T18:30', '12-31T19:00']])
    expect(civil(schedule('2026-12-31T18:59'), us)).toEqual([['跨年', '01-01T08:30', '01-01T09:00']])
  })

  it('keeps elapsed planned work and future snoozes from blocking unrelated tasks', () => {
    const tasks = [
      work('稍后', { snoozedUntil: '2026-08-03T17:00' }),
      work('已解除', { pinnedUntil: '2026-08-03T13:00', snoozedUntil: '2026-08-03T15:00' }),
      work('待定', { deadline: '9999-12-31' }), work('未设置', { deadline: '未确定' }),
    ]
    expect(civil(findSuggestedWorkSlots(tasks, [], [], now, zone))).toEqual([['已解除', '08-03T16:30', '08-03T17:00']])
  })

  it('also cautions about an earlier start with no end on the same day', () => {
    const rows = findSuggestedWorkSlots([work('课后')], [], [activity('2026-08-03T07:45', null)], now, zone)
    expect(rows[0].slot.reason).toMatch(/结束.*核对|核对.*结束/u)
  })

  it('honors a legacy reference to an actual unfinished task without interpreting free text as an id', () => {
    const rows = findSuggestedWorkSlots([work('第一步'), work('第二步', { dependencies: ['第一步'] })], [], [], now, zone)
    expect(rows.map(row => row.task.id)).toEqual(['第一步'])
  })

  it('can place a short urgent task before flexible work without losing the latter', () => {
    const tasks = [work('可稍后', { priority: '高', estimatedMinutes: 120 }), work('马上交', { priority: '低', deadline: '2026-08-03T17:00' })]
    expect(civil(findSuggestedWorkSlots(tasks, [], [], now, zone))).toEqual([
      ['马上交', '08-03T16:30', '08-03T17:00'], ['可稍后', '08-03T17:00', '08-03T19:00'],
    ])
  })
})
