import type { Task } from '../types'
import { isDateOnly } from './timeSemantics'

export type BrowserNotificationPermission = NotificationPermission | 'unsupported'

export interface BrowserReminderJob {
  key: string
  reminderId: string
  delayMs: number
  title: string
  body: string
}

const RECENT_GRACE_MS = 60_000
const MAX_TIMEOUT_MS = 2_147_000_000

export function toDateTimeLocalValue(date: Date): string {
  if (!Number.isFinite(date.getTime())) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function validReminderTime(value: string) {
  return /^\d{4}-\d{2}-\d{2}T[0-2]\d:[0-5]\d/u.test(value)
    && value.slice(11, 13) < '24' && Number.isFinite(Date.parse(value))
    && new Date(value.slice(0, 10)).toISOString().slice(0, 10) === value.slice(0, 10)
}

export function defaultReminderTime(deadline: string, channel: 'browser' | 'email') {
  if (!validReminderTime(deadline)) return ''
  return toDateTimeLocalValue(new Date(Date.parse(deadline) - (channel === 'browser' ? 3_600_000 : 0)))
}

function reminderBody(task: Task) {
  if (isDateOnly(task.deadline)) return task.nextAction + '。截止日期为 ' + task.deadline
  if (!validReminderTime(task.deadline)) return task.nextAction
  const time = new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(task.deadline))
  return task.nextAction + '。截止时间为 ' + time
}

export function getBrowserNotificationPermission(): BrowserNotificationPermission {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported'
  }
  return window.Notification.permission
}

export async function requestBrowserNotificationPermission(): Promise<BrowserNotificationPermission> {
  const current = getBrowserNotificationPermission()
  if (current === 'unsupported' || current !== 'default') return current
  return window.Notification.requestPermission()
}

export function buildBrowserReminderJobs(
  tasks: Task[],
  now = new Date(),
): BrowserReminderJob[] {
  return browserJobs(tasks, now, MAX_TIMEOUT_MS)
}

function browserJobs(tasks: Task[], now: Date, horizon: number): BrowserReminderJob[] {
  const nowTime = now.getTime()
  return tasks.filter(task => task.status !== '已完成').flatMap((task) =>
    task.reminders.flatMap((reminder) => {
      if (reminder.channel !== 'browser' || !reminder.enabled) return []
      const scheduledTime = new Date(reminder.scheduledAt).getTime()
      if (!validReminderTime(reminder.scheduledAt)) return []
      const rawDelay = scheduledTime - nowTime
      if (rawDelay < -RECENT_GRACE_MS || rawDelay > horizon) return []
      return [
        {
          key: `${reminder.id}:${reminder.scheduledAt}`,
          reminderId: reminder.id,
          delayMs: Math.max(0, rawDelay),
          title: `学生事务管家 · ${task.title}`,
          body: reminderBody(task),
        },
      ]
    }),
  )
}

export function scheduleBrowserNotifications(
  tasks: Task[],
  delivered: Set<string>,
  onError?: () => void,
): () => void {
  if (getBrowserNotificationPermission() !== 'granted') return () => undefined

  const now = new Date()
  const cancel = browserJobs(tasks, now, Infinity).flatMap((job) => {
    if (delivered.has(job.key)) return []
    const due = now.getTime() + job.delayMs
    // A long-lived page may outlast one signed 32-bit browser timeout.
    // Recalculate from the target instant so a late wake-up adds no drift.
    let timeout = window.setTimeout(wake, Math.min(job.delayMs, MAX_TIMEOUT_MS))
    function wake() {
      if (delivered.has(job.key) || getBrowserNotificationPermission() !== 'granted') return
      const remaining = due - Date.now()
      if (remaining > 0) {
        timeout = window.setTimeout(wake, Math.min(remaining, MAX_TIMEOUT_MS))
        return
      }
      try {
        new window.Notification(job.title, {
          body: job.body,
          tag: job.reminderId,
        })
        delivered.add(job.key)
      } catch {
        onError?.()
      }
    }
    return [() => window.clearTimeout(timeout)]
  })

  return () => cancel.forEach(stop => stop())
}
