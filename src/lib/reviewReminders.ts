import type { ReminderRecord, WorkspaceV8 } from '../domain/v2/types'
import type { Reminder, Task } from '../types'
import { validReminderTime } from './notifications'

function editable(record: ReminderRecord) {
  return !record.sentAt && (record.status === 'draft' || record.status === 'scheduled')
    && (record.channel === 'browser' || record.channel === 'email')
}

// The email switch represents a local plan only. Its state is independent of
// the transport status. A failed or previously sent record is never a plan.
export function withReviewReminders(tasks: Task[], records: ReminderRecord[]): Task[] {
  const plans = new Map<string, Reminder[]>()
  for (const record of records) {
    if (!editable(record)) continue
    const list = plans.get(record.taskId) ?? []
    const scheduledAt = record.scheduledAt ?? ''
    const enabled = validReminderTime(scheduledAt) && (record.status === 'scheduled'
      || record.channel === 'email' && record.legacyData?.localPlanEnabled === true)
    list.push({ id: record.id, channel: record.channel, scheduledAt, enabled })
    plans.set(record.taskId, list)
  }
  return tasks.map(task => ({ ...task, reminders: plans.get(task.id) ?? [] }))
}

// Apply only explicit per-ID changes. Preserve unknown extensions, plans not
// present in this editor and delivery history even if a stale ID is reused.
export function updatedReminderRecords(current: WorkspaceV8, previous: Task[], next: Task[]): ReminderRecord[] {
  if (previous === next) return current.reminderRecords
  const existing = new Set(current.tasks.map(task => task.id))
  const old = new Map(previous.map(task => [task.id, task.reminders]))
  const records = new Map(current.reminderRecords.map(record => [record.id, record]))
  for (const task of next) {
    const prior = old.get(task.id)
    if (!prior || prior === task.reminders || !existing.has(task.id)) continue
    const remaining = new Map(prior.map(reminder => [reminder.id, reminder]))
    function write(plan: Reminder, removed = false) {
      if (plan.channel === 'wechat-placeholder') return
      const record = records.get(plan.id)
      if (record && (!editable(record) || record.taskId !== task.id || record.channel !== plan.channel)) return
      if (!record && removed) return
      const scheduledAt = removed ? record?.scheduledAt ?? null : validReminderTime(plan.scheduledAt) ? plan.scheduledAt : null
      const enabled = !removed && plan.enabled && !!scheduledAt
      records.set(plan.id, {
        ...(record ?? { id: plan.id, taskId: task.id, channel: plan.channel, sentAt: null, errorCode: null }),
        scheduledAt, status: plan.channel === 'browser' && enabled ? 'scheduled' : 'draft',
        ...(plan.channel === 'email' ? { legacyData: { ...record?.legacyData, localPlanEnabled: enabled } } : {}),
      })
    }
    for (const plan of task.reminders) {
      const was = remaining.get(plan.id)
      remaining.delete(plan.id)
      if (was && was.channel === plan.channel && was.scheduledAt === plan.scheduledAt && was.enabled === plan.enabled) continue
      write(plan)
    }
    for (const plan of remaining.values()) write(plan, true)
  }
  return [...records.values()]
}
