import type { RiskFlag, Task } from '../types'
import { isMaterialSatisfied, materialStatusFromLegacy } from './domainEntities'
import { isDateOnly } from './timeSemantics'

const hour = 60 * 60 * 1000

const priorityWeight: Record<Task['priority'], number> = {
  高: 30,
  中: 15,
  低: 0,
}

export interface TaskPriorityResult {
  score: number
  reasons: string[]
  risks: RiskFlag[]
  isPinned: boolean
  isSnoozed: boolean
}

function isFuture(value: string | undefined, now: Date): boolean {
  if (!value) return false
  const time = new Date(value).getTime()
  return Number.isFinite(time) && time > now.getTime()
}

function readDeadline(value: string) {
  // Date alone is a civil day, never a midnight instant in the user's time zone.
  if (!isDateOnly(value.slice(0, 10))) return null
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? { date, dateOnly: value.length === 10 } : null
}

function civilDay(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
}

function countdown(delta: number, days: number, dateOnly: boolean) {
  const elapsed = Math.abs(delta)
  const past = delta < 0
  if (dateOnly || elapsed >= 24 * hour && days > 0) {
    if (past) return `已逾期 ${days} 天`
    return days === 0 ? '今天截止' : days === 1 ? '明天截止' : `${days} 天后截止`
  }
  if (!elapsed) return '现在截止'
  const minutes = Math.floor(elapsed / 60000)
  const hours = Math.floor(minutes / 60)
  const parts = [hours && hours + ' 小时', minutes % 60 && minutes % 60 + ' 分钟']
  const duration = parts.filter(Boolean).join(' ') || '不足 1 分钟'
  return past ? '已逾期 ' + duration : duration + '后截止'
}

function deadlineDistance(value: string, now: Date) {
  const deadline = readDeadline(value)
  if (!deadline) return null
  const { date, dateOnly } = deadline
  // Calendar labels compare local days. Risk thresholds use elapsed hours for timed tasks.
  const dayDelta = (dateOnly ? date.getTime() : civilDay(date)) - civilDay(now)
  const delta = dateOnly ? dayDelta : date.getTime() - now.getTime()
  const label = countdown(delta, Math.abs(dayDelta) / (24 * hour), dateOnly)
  return { dateOnly, hoursLeft: delta / hour, label }
}

export function calculateTaskPriority(
  task: Task,
  allTasks: Task[] = [task],
  now = new Date(),
): TaskPriorityResult {
  if (task.status === '已完成') {
    return { score: -1, reasons: ['任务已完成'], risks: [], isPinned: false, isSnoozed: false }
  }

  const reasons: string[] = []
  const risks = new Set<RiskFlag>()
  const isPinned = isFuture(task.pinnedUntil, now)
  const isSnoozed = isFuture(task.snoozedUntil, now)
  const deadline = deadlineDistance(task.deadline, now)
  let score = priorityWeight[task.priority]

  if (!deadline) {
    score += 65
    risks.add('待确认')
    reasons.push('截止时间需要核对')
  } else if (deadline.hoursLeft < 0) {
    score += 120
    risks.add('已逾期')
    reasons.push(deadline.label)
  } else if (deadline.hoursLeft <= 24) {
    score += 70
    risks.add('紧急')
    reasons.push(deadline.dateOnly ? deadline.label : '24 小时内截止')
  } else if (deadline.hoursLeft <= 72) {
    score += 45
    reasons.push('3 天内截止')
  } else if (deadline.hoursLeft <= 7 * 24) {
    score += 20
    reasons.push('一周内截止')
  } else {
    score += 5
  }

  const missingCount = task.materials.filter((material) =>
    materialStatusFromLegacy(material.done, material.status) === 'missing').length
  if (missingCount > 0) {
    score += Math.min(36, 12 + missingCount * 6)
    risks.add('缺材料')
    reasons.push(`仍缺 ${missingCount} 项材料`)
  }

  const unfinishedDependencies = (task.dependencyIds ?? [])
    .map((dependencyId) => allTasks.find((candidate) => candidate.id === dependencyId))
    .filter((dependency) => dependency && dependency.status !== '已完成').length
  const freeTextDependencies = task.dependencies.length
  const dependencyCount = unfinishedDependencies || freeTextDependencies
  if (dependencyCount > 0) {
    score += 18
    risks.add('有依赖')
    reasons.push(`有 ${dependencyCount} 项前置事项未完成`)
  }

  if (task.riskFlags.includes('待确认')) {
    score += 12
    risks.add('待确认')
    reasons.push('关键信息需要核对')
  }
  if (task.estimatedMinutes >= 180) {
    score += 10
    reasons.push(`预计需要 ${formatDuration(task.estimatedMinutes)}，建议提前开工`)
  }
  if (task.status === '进行中') {
    score += 8
    reasons.push('已经开始，优先收尾')
  }
  if (task.priority === '高') reasons.push('你设为高优先级')
  if (typeof task.manualPriority === 'number' && Number.isFinite(task.manualPriority)) {
    score += Math.max(-100, Math.min(100, task.manualPriority))
    reasons.push('包含你的手动排序调整')
  }
  if (isPinned) {
    score += 1000
    reasons.unshift('你已置顶')
  }
  if (isSnoozed && !isPinned) {
    score -= 500
    reasons.unshift(`已稍后到 ${formatDeadline(task.snoozedUntil!, now)}`)
  }

  return {
    score,
    reasons: reasons.length ? [...new Set(reasons)] : ['按截止时间与当前状态排序'],
    risks: [...risks],
    isPinned,
    isSnoozed,
  }
}

export function getTaskScore(task: Task, now = new Date()): number {
  return calculateTaskPriority(task, [task], now).score
}

export function getFocusTasks(
  tasks: Task[],
  now = new Date(),
  limit = 3,
): Task[] {
  const ranked = [...tasks]
    .filter((task) => task.status !== '已完成')
    .filter((task) => {
      const result = calculateTaskPriority(task, tasks, now)
      return !result.isSnoozed || result.isPinned
    })
    .sort((a, b) => calculateTaskPriority(b, tasks, now).score - calculateTaskPriority(a, tasks, now).score)
  const hasReadyTask = ranked.some((task) => calculateTaskPriority(task, tasks, now).risks.every((risk) => risk !== '有依赖'))
  const actionable = hasReadyTask
    ? ranked.filter((task) => calculateTaskPriority(task, tasks, now).risks.every((risk) => risk !== '有依赖'))
    : ranked
  const selected: Task[] = []
  const representedProjects = new Set<string>()
  for (const task of actionable) {
    const projectKey = task.projectId ?? `standalone:${task.id}`
    if (representedProjects.has(projectKey)) continue
    selected.push(task)
    representedProjects.add(projectKey)
    if (selected.length >= limit) return selected
  }
  for (const task of actionable) {
    if (!selected.some((candidate) => candidate.id === task.id)) selected.push(task)
    if (selected.length >= limit) break
  }
  return selected
}

export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`
}

export function deadlineParts(value: string, now = new Date()) {
  const deadline = readDeadline(value)
  if (!deadline) return null
  const { date, dateOnly } = deadline
  const timeZone = dateOnly ? 'UTC' : undefined
  const year = dateOnly ? date.getUTCFullYear() : date.getFullYear()
  return {
    year: year === now.getFullYear() ? '' : year + '年',
    date: new Intl.DateTimeFormat('zh-CN', { timeZone, month: 'long', day: 'numeric' }).format(date),
    weekday: new Intl.DateTimeFormat('zh-CN', { timeZone, weekday: 'short' }).format(date),
    time: dateOnly ? '未注明时刻'
      : new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date),
  }
}

export function formatDeadline(deadline: string, now = new Date()): string {
  const parts = deadlineParts(deadline, now)
  return parts ? `${parts.year}${parts.date}${parts.weekday} ${parts.time}` : '时间待确认'
}

export function formatDeadlineDistance(deadline: string, now = new Date()): string {
  return deadlineDistance(deadline, now)?.label ?? '日期待确认'
}

export function getMaterialProgress(task: Task): {
  done: number
  total: number
} {
  return {
    done: task.materials.filter((material) => isMaterialSatisfied(material.done, material.status)).length,
    total: task.materials.length,
  }
}
