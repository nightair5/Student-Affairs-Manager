import { describe, expect, it, vi } from 'vitest'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import type { ReminderRecord } from '../domain/v2/types'
import type { Reminder, Task } from '../types'
import { buildBrowserReminderJobs, defaultReminderTime, scheduleBrowserNotifications, toDateTimeLocalValue } from './notifications'
import { updateTaskWithHistory } from './taskUpdates'
import { updatedReminderRecords, withReviewReminders } from './reviewReminders'

const at = '2027-01-03T16:30'
const now = new Date('2027-01-03T16:00')
const task: Task = {
  id: 'task-1', title: '提交课程报告', category: '课程', status: '待开始', deadline: '',
  estimatedMinutes: 30, nextAction: '核对格式', description: '', priority: '中', riskFlags: [],
  materials: [], dependencies: [], reminders: [], sourceIds: [], priorityReason: '',
  createdAt: at, updatedAt: at, history: [],
}
const browser: Reminder = { id: 'r1', channel: 'browser', enabled: true, scheduledAt: at }
const email: Reminder = { ...browser, id: 'r2', channel: 'email' }
function record(id: string, patch: Partial<ReminderRecord> = {}): ReminderRecord {
  return { id, taskId: task.id, channel: 'browser', scheduledAt: at, status: 'scheduled', errorCode: null, sentAt: null, ...patch }
}
function workspace(reminderRecords: ReminderRecord[]) {
  return { ...createGoldenWorkspaceV8(), reminderRecords }
}

describe('本机提醒计划的保存与恢复', () => {
  it('首次新增两种提醒，邮件仍是本机草稿，重复保存不增加记录', () => {
    const next = [{ ...task, reminders: [browser, email] }]
    const saved = updatedReminderRecords(workspace([]), [task], next)
    expect(saved).toMatchObject([
      { id: browser.id, channel: 'browser', status: 'scheduled', sentAt: null },
      { id: email.id, channel: 'email', status: 'draft', sentAt: null },
    ])
    const restored = withReviewReminders([task], structuredClone(saved))
    expect(restored).toEqual(next)
    expect(updatedReminderRecords(workspace(saved), [task], next)).toEqual(saved)
    expect(buildBrowserReminderJobs(restored, now).map(job => job.reminderId)).toEqual([browser.id])
  })

  it('同渠道的每个 ID 单独调整，关闭并重新打开保留时间', () => {
    const initial = workspace([record('r1'), record('r3', { scheduledAt: '2027-01-03T17:00', legacyData: { key: 'keep' } })])
    const rows = withReviewReminders([task], initial.reminderRecords)
    const changed = [{ ...task, reminders: rows[0].reminders.map(r => r.id === 'r1' ? { ...r, enabled: false } : r) }]
    const saved = updatedReminderRecords(initial, rows, changed)
    expect(saved[0]).toMatchObject({ status: 'draft', scheduledAt: at })
    expect(saved[1]).toEqual(initial.reminderRecords[1])
    const restored = withReviewReminders([task], saved)
    expect(buildBrowserReminderJobs(restored, now).map(job => job.reminderId)).toEqual(['r3'])
    expect(updatedReminderRecords(workspace(saved), restored, rows)).toEqual(initial.reminderRecords)
  })

  it('从编辑列表移除的可用计划停用，其他任务和未显示记录不变', () => {
    const records = [record('r1'), record('r2', { taskId: 'task-2' }), record('r3', { status: 'unsupported' })]
    const before = withReviewReminders([task], records)
    const after = updatedReminderRecords(workspace(records), before, [task])
    expect(after[0]).toMatchObject({ status: 'draft', scheduledAt: at })
    expect(after.slice(1)).toEqual(records.slice(1))
    expect(buildBrowserReminderJobs(withReviewReminders([task], after), now)).toEqual([])
  })

  it('改时间不重置其他行或旧扩展字段，邮件关闭后仍是未发送的草稿', () => {
    const records = [record('r2', { channel: 'email', status: 'draft', legacyData: { key: 'keep' } })]
    const rows = withReviewReminders([task], records)
    const next = [{ ...task, reminders: [{ ...email, scheduledAt: '2027-01-03T19:00' }] }]
    const saved = updatedReminderRecords(workspace(records), rows, next)
    expect(withReviewReminders([task], saved)).toEqual(next)
    const off = updatedReminderRecords(workspace(saved), next, [{ ...task, reminders: [{ ...next[0].reminders[0], enabled: false }] }])
    expect(off[0]).toMatchObject({ legacyData: { key: 'keep' }, status: 'draft', sentAt: null })
    expect(withReviewReminders([task], off)[0].reminders[0]).toMatchObject({ enabled: false, scheduledAt: '2027-01-03T19:00' })
  })

  it.each(['sent', 'failed', 'unsupported'] as const)('即使旧界面使用同一 ID 也不重写 %s', status => {
    const records = [record('r1', { status, errorCode: status === 'failed' ? 'ERR' : null,
      sentAt: status === 'sent' ? at : null })]
    const before = [{ ...task, reminders: [{ ...browser, enabled: false }] }]
    const next = [{ ...task, reminders: [browser] }]
    expect(updatedReminderRecords(workspace(records), before, next)).toEqual(records)
  })

  it('未编辑的计划不覆盖另一处更新，也不跨任务复用 ID', () => {
    const records = [record('r1', { scheduledAt: '2027-01-03T19:00' }), record('r2', { taskId: 'task-2' })]
    const before = [{ ...task, reminders: [browser] }]
    const next = [{ ...task, title: '更新后的标题', reminders: [browser, email] }]
    expect(updatedReminderRecords(workspace(records), before, next)).toEqual(records)
  })

  it('历史记录不作为计划出现，也不会被新编辑覆盖', () => {
    const history = [
      record('sent', { status: 'sent', sentAt: at }), record('failed', { status: 'failed', errorCode: 'NOT_CONFIGURED' }),
      record('legacy', { status: 'draft', sentAt: at }), record('wechat', { channel: 'wechat-placeholder', status: 'unsupported' }),
    ]
    const rows = withReviewReminders([{ ...task, reminders: [browser] }], history)
    expect(rows[0].reminders).toEqual([])
    const saved = updatedReminderRecords(workspace(history), rows, [{ ...task, reminders: [browser] }])
    expect(saved.slice(0, history.length)).toEqual(history)
    expect(saved).toHaveLength(history.length + 1)
  })
})

describe('通知调度只使用可用的浏览器时间', () => {
  it.each(['', '时间待定', '2027-01-03'])('没有具体截止时刻时不代填提醒时间 %s', due => {
    expect(defaultReminderTime(due, 'browser')).toBe('')
    expect(defaultReminderTime(due, 'email')).toBe('')
    const jobs = buildBrowserReminderJobs([{ ...task, deadline: due, reminders: [browser] }], now)
    expect(jobs).toHaveLength(1)
    expect(jobs[0].body).toContain(task.nextAction)
    expect(jobs[0].body).not.toMatch(/NaN|Invalid|\d{1,2}:\d{2}/u)
    if (due === '2027-01-03') expect(jobs[0].body).toContain(due)
  })

  it('有效截止时刻按本地时间推荐，并防止无效日期污染输入框', () => {
    expect(defaultReminderTime('2027-01-03T17:30', 'browser')).toBe(at)
    expect(defaultReminderTime('2027-01-03T17:30', 'email')).toBe('2027-01-03T17:30')
    expect(toDateTimeLocalValue(new Date(''))).toBe('')
  })

  it.each(['', '2027-01-03', '2027-02-31T16:30', '2027-01-03T24:00', '无效'])('无效或不完整的提醒时间不启用 %s', scheduledAt => {
    const next = [{ ...task, reminders: [{ ...browser, scheduledAt }] }]
    const saved = updatedReminderRecords(workspace([]), [task], next)
    expect(saved[0]?.status).toBe('draft')
    expect(buildBrowserReminderJobs(next, now)).toEqual([])
    expect(withReviewReminders([task], saved)[0].reminders[0].enabled).toBe(false)
  })

  it('完成后不调度，恢复任务后仍使用原计划', () => {
    const active = { ...task, deadline: '2027-01-03T18:00', reminders: [browser] }
    expect(buildBrowserReminderJobs([{ ...active, status: '已完成' }], now)).toEqual([])
    expect(buildBrowserReminderJobs([active], now)).toHaveLength(1)
  })
})

describe('提醒时间超过一次浏览器定时器上限', () => {
  it.each(['正常', '取消', '权限撤销'])('仅在页面存活且授权有效时准点提醒一次 %s', outcome => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(now)
      const calls: string[] = []
      class TestNotification {
        static permission = 'granted'
        constructor(title: string) { calls.push(title) }
      }
      vi.stubGlobal('window', { setTimeout, clearTimeout, Notification: TestNotification })
      const delay = 62 * 86_400_000
      const plan = { ...browser, scheduledAt: new Date(now.getTime() + delay).toISOString() }
      const delivered = new Set<string>()
      const stop = scheduleBrowserNotifications([{ ...task, reminders: [plan, email] }], delivered)
      vi.advanceTimersByTime(delay - 1)
      expect(calls).toEqual([])
      if (outcome === '取消') stop()
      if (outcome === '权限撤销') TestNotification.permission = 'denied'
      vi.advanceTimersByTime(60_000)
      expect(calls).toEqual(outcome === '正常' ? ['学生事务管家 · ' + task.title] : [])
      expect(delivered.size).toBe(calls.length)
      stop()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })
})

it('关闭的本机计划修改时间后，历史能区分修改前后', () => {
  const prior = { ...task, reminders: [{ ...email, enabled: false }] }
  const changed = updateTaskWithHistory(prior, { reminders: [{ ...email, enabled: false, scheduledAt: '2027-01-03T19:00' }] })
  const record = changed.history.at(-1)!
  expect(record.before).toContain('已关闭')
  expect(record.after).toContain('已关闭')
  expect(record.before).toContain('16:30')
  expect(record.after).toContain('19:00')
})
