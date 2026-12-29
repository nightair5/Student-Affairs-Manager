import type { Project, Task } from '../types'
import { calendarPoint } from './calendarEvents'
import { calculateTaskPriority } from './taskLogic'
import { DEFAULT_WORKSPACE_TIMEZONE } from './timeSemantics'

// The legacy milestone projection can contain the first confirmed task's
// date. Recompute the display from current tasks without writing it back.
export function projectAgenda(project: Project, tasks: Task[], now = new Date()) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_WORKSPACE_TIMEZONE
  const keys = new Map<string, string>()
  function key(value: string) {
    if (!keys.has(value)) keys.set(value, calendarPoint(value, zone)?.sortKey ?? '')
    return keys.get(value) ?? ''
  }
  function compare(a: string, b: string) {
    const left = key(a) || '~'
    const right = key(b) || '~'
    return left < right ? -1 : left > right ? 1 : 0
  }
  const projectTasks = tasks.filter(task => task.projectId === project.id)
    .sort((a, b) => compare(a.deadline, b.deadline))
  const pending = projectTasks.filter(task => task.status !== '已完成')
  const nextDeadline = pending.find(task => key(task.deadline))?.deadline
  const ready = pending.filter(task => {
    if (task.dependencyIds?.some(id => tasks.find(candidate => candidate.id === id)?.status !== '已完成')) return false
    const state = calculateTaskPriority(task, tasks, now)
    return state.isPinned || !state.isSnoozed
  })
  const nextTask = ready.find(task => calculateTaskPriority(task, tasks, now).isPinned) ?? ready[0]
  const milestones = project.milestones.map(stage => {
    const members = projectTasks.filter(task => task.milestoneId === stage.id)
    const open = members.filter(task => task.status !== '已完成')
    const dueAt = members.length && stage.id.startsWith('milestone:')
      ? (open.length ? open : members).find(task => key(task.deadline))?.deadline ?? ''
      : stage.dueAt
    // A partial confirmation can leave the auto-generated objective blank.
    // Fill only the view, using the confirmed members of this project.
    const objective = stage.objective || members.map(task => task.title).join('、')
    return { ...stage, objective, dueAt, members }
  }).sort((a, b) => compare(a.dueAt, b.dueAt))
  const currentMilestone = milestones.find(stage => stage.status !== '已完成'
    && (!stage.members.length || stage.members.some(task => task.status !== '已完成')))
    ?? milestones.find(stage => stage.status !== '已完成') ?? milestones.at(-1)
  const ungrouped = projectTasks.filter(task => !milestones.some(stage => stage.id === task.milestoneId))
  return { projectTasks, milestones, currentMilestone, nextDeadline, nextTask, ungrouped, hasPending: !!pending.length }
}
