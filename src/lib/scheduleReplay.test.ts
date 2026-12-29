import { expect, it } from 'vitest'
import type { CourseBlock, Event, Task } from '../types'
import { demoTasks } from '../data/demo'
import { findSuggestedWorkSlots } from './scheduling'

// 44 quarter-hour boundaries, each sampled on the boundary and one second
// later. The same three items must still fit before the following afternoon.
it('reserves non-overlapping work time across the school day without dropping work', () => {
  const day = '2026-12-29T'
  const stamp = (clock: string) => day + clock + '+08:00'
  const tasks: Task[] = [30, 30, 120].map((estimatedMinutes, index) => ({
    ...demoTasks[0], id: 'item-' + index, title: '项目材料' + index, estimatedMinutes, status: '待开始',
    priority: '中', dependencyIds: [], dependencies: [], materials: [], plannedStart: undefined,
    snoozedUntil: undefined, pinnedUntil: undefined, riskFlags: [], deadline: '2026-12-30T16:00:00+08:00',
  }))
  const course: CourseBlock = { id: 'c', title: '课程', weekday: 2, startTime: '14:30', endTime: '15:45', createdAt: stamp('08:00:00') }
  const event: Event = {
    id: 'e', title: '培训', description: '参加培训', startAt: stamp('11:00:00'), endAt: stamp('12:15:00'),
    needsConfirmation: false, evidenceIds: [], createdAt: stamp('08:00:00'), updatedAt: stamp('08:00:00'),
  }
  const busy = [['11:00:00', '12:15:00'], ['14:30:00', '15:45:00']].map(range => range.map(clock => Date.parse(stamp(clock))))
  const before = structuredClone(tasks)
  for (let quarter = 0; quarter < 44; quarter++) {
    for (const second of [0, 1]) {
      const now = new Date(Date.parse(stamp('08:00:00')) + quarter * 900_000 + second * 1000)
      const rows = findSuggestedWorkSlots(tasks, [course], [event], now, 'Asia/Shanghai')
      expect(new Set(rows.map(({ task }) => task.id)).size).toBe(3)
      const occupied = [...busy]
      for (const { task, slot } of rows) {
        const start = Date.parse(slot.start)
        const end = Date.parse(slot.end)
        expect(start).toBeGreaterThanOrEqual(now.getTime())
        expect(end).toBeLessThanOrEqual(Date.parse(task.deadline))
        expect(end - start).toBe(task.estimatedMinutes * 60_000)
        expect(occupied.some(([from, to]) => start < to && end > from)).toBe(false)
        occupied.push([start, end])
      }
    }
  }
  expect(tasks).toEqual(before)
})
