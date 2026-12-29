import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { demoTasks } from '../data/demo'
import { calculateTaskPriority, formatDeadlineDistance, getFocusTasks } from './taskLogic'
import { watchTaskClock } from './useTaskClock'

describe('clock for visible task lists', () => {
  const at = new Date(2026, 11, 31, 23, 59, 45, 600)
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
  })
  afterEach(() => { vi.useRealTimers() })

  it('switches an untimed deadline at midnight and wakes a snoozed item without a user action', () => {
    const page = Object.assign(new EventTarget(), { hidden: false })
    const task = { ...demoTasks[0], deadline: '2026-12-31', snoozedUntil: '2027-01-01T00:00',
      pinnedUntil: undefined, status: '待开始' as const }
    const labels: string[] = []
    const counts: number[] = []
    const stop = watchTaskClock(now => {
      labels.push(formatDeadlineDistance(task.deadline, now))
      counts.push(getFocusTasks([task], now).length)
    }, page, new EventTarget())
    vi.advanceTimersByTime(14_399)
    expect(labels).toEqual(['今天截止'])
    vi.advanceTimersByTime(1)
    expect(labels).toEqual(['今天截止', '已逾期 1 天'])
    expect(counts).toEqual([0, 1])
    vi.advanceTimersByTime(60_000)
    expect(labels).toHaveLength(3)
    stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('pauses while hidden, refreshes immediately after resuming and unregisters on unmount', () => {
    const page = Object.assign(new EventTarget(), { hidden: true })
    const host = new EventTarget()
    const update = vi.fn()
    const stop = watchTaskClock(update, page, host)
    expect(vi.getTimerCount()).toBe(0)
    page.hidden = false
    page.dispatchEvent(new Event('visibilitychange'))
    expect(update).toHaveBeenLastCalledWith(at)
    page.hidden = true
    page.dispatchEvent(new Event('visibilitychange'))
    host.dispatchEvent(new Event('focus'))
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(180_000)
    expect(update).toHaveBeenCalledTimes(1)
    page.hidden = false
    for (const event of ['focus', 'pageshow', 'focus']) host.dispatchEvent(new Event(event))
    expect(update).toHaveBeenLastCalledWith(new Date(at.getTime() + 180_000))
    expect(update).toHaveBeenCalledTimes(4)
    expect(vi.getTimerCount()).toBe(1)
    stop()
    host.dispatchEvent(new Event('pageshow'))
    host.dispatchEvent(new Event('focus'))
    page.dispatchEvent(new Event('visibilitychange'))
    expect(update).toHaveBeenCalledTimes(4)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('updates the 24-hour warning without changing the saved task', () => {
    const task = { ...demoTasks[0], deadline: '2027-01-02T00:00', status: '待开始' as const }
    const original = structuredClone(task)
    const flags: boolean[] = []
    const stop = watchTaskClock(time => flags.push(calculateTaskPriority(task, [task], time).risks.includes('紧急')),
      Object.assign(new EventTarget(), { hidden: false }), new EventTarget())
    vi.advanceTimersByTime(14_400)
    expect(flags).toEqual([false, true])
    expect(task).toEqual(original)
    stop()
  })
})
