import { describe, expect, it } from 'vitest'
import { demoTasks } from '../data/demo'
import type { Task } from '../types'
import { getFocusTasks } from './taskLogic'
import { snoozeUntilTomorrow, updateTaskWithHistory } from './taskUpdates'

describe('task updates', () => {
  it('records each changed field with before and after values', () => {
    const result = updateTaskWithHistory(
      demoTasks[0],
      {
        category: '课程',
        estimatedMinutes: 90,
      },
      '2026-07-31T12:00:00.000Z',
    )

    expect(result.category).toBe('课程')
    expect(result.estimatedMinutes).toBe(90)
    expect(result.history).toHaveLength(2)
    expect(result.history[0]).toMatchObject({
      field: '分类',
      before: '比赛',
      after: '课程',
    })
  })

  it('does not add history when nothing changes', () => {
    const task = demoTasks[0]
    expect(updateTaskWithHistory(task, { title: task.title })).toBe(task)
  })

  it('records a material status transition against the material entity', () => {
    const task = demoTasks[0]
    const materials = task.materials.map((material) => material.id === 'mat-2'
      ? { ...material, done: true, status: 'submitted' as const }
      : material)
    const result = updateTaskWithHistory(
      task,
      { materials },
      '2026-08-01T10:00:00.000Z',
    )

    expect(result.materials.find((material) => material.id === 'mat-2')?.status).toBe('submitted')
    expect(result.history.at(-1)).toMatchObject({
      entityType: 'material',
      entityId: 'mat-2',
      action: 'material_status_changed',
      before: 'missing',
      after: 'submitted',
    })
  })
})

describe('首页稍后处理与置顶撤销', () => {
  const now = new Date('2027-01-03T08:00:00')
  const pin = new Date('2027-01-10T08:00:00').toISOString()
  const changedAt = '2027-01-03T01:03:00.000Z'
  const first: Task = { ...demoTasks[0], pinnedUntil: pin, snoozedUntil: undefined, history: [] }

  it('取消置顶是有记录的清除，再次清除不重复记账', () => {
    const next = updateTaskWithHistory(first, { pinnedUntil: undefined }, changedAt)
    expect(next.pinnedUntil).toBeUndefined()
    expect(next.history).toMatchObject([{ field: '置顶至', before: pin, after: '' }])
    expect(updateTaskWithHistory(next, { pinnedUntil: undefined })).toBe(next)
  })

  it.each([true, false])('明天九点前退出今日，撤销保留期间的其他修改，原置顶 %s', pinned => {
    const original = pinned ? first : { ...first, pinnedUntil: undefined }
    const plan = snoozeUntilTomorrow(original, now)
    const later = updateTaskWithHistory(original, plan.patch)
    expect(later.pinnedUntil).toBeUndefined()
    expect(later.snoozedUntil).toBe(new Date('2027-01-04T09:00:00').toISOString())
    expect(getFocusTasks([later], now)).toEqual([])
    const edited = updateTaskWithHistory(later, { title: '更新后的名称' })
    const restored = plan.undo(edited, changedAt)
    expect(restored.title).toBe('更新后的名称')
    expect(restored.pinnedUntil).toBe(original.pinnedUntil)
    expect(restored.snoozedUntil).toBeUndefined()
    expect(getFocusTasks([restored], now)).toEqual([restored])
    expect(restored.history.filter(h => h.field === '稍后处理至').map(h => h.after)).toEqual([later.snoozedUntil, ''])
    expect(plan.undo(restored, changedAt)).toBe(restored)
  })

  it('旧撤销不覆盖重新设置的稍后或置顶，也不能操作无关任务', () => {
    const plan = snoozeUntilTomorrow(first, now)
    const later = updateTaskWithHistory(first, plan.patch)
    const another = { ...later, id: 'other' }
    const changed = { ...later, snoozedUntil: pin }
    expect(plan.undo(another, changedAt)).toBe(another)
    expect(plan.undo(changed, changedAt)).toBe(changed)
    expect(plan.undo({ ...later, pinnedUntil: changedAt }, changedAt).pinnedUntil).toBe(changedAt)
  })
})
