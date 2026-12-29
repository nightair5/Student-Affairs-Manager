import type { ScopedAction } from './noticeScope'
import type { RecognitionResult, TaskSuggestionV2 } from './types'

// Only coalesce identical source text with identical scope, including the
// resolved day, audience and attachments. Do this before allocating any IDs.
export function distinctActions(actions: ScopedAction[]) {
  const keys = new Set<string>()
  const distinct = actions.filter(action => {
    const key = JSON.stringify(action)
    if (keys.has(key)) return false
    keys.add(key)
    return true
  })
  return { distinct, repeats: actions.length - distinct.length }
}

function lists(result: RecognitionResult) {
  return [result.standaloneTasks, ...result.milestones.flatMap(stage =>
    [stage.tasks, ...stage.workPackages.map(group => group.tasks)])]
}

function warnGroup(result: RecognitionResult, group: TaskSuggestionV2[], kind: 'repeat' | 'duplicate') {
  const first = group[0]
  const id = (kind + '-' + first.tempId).slice(0, 100)
  if (result.conflicts.some(c => c.id === id)) return
  if (result.conflicts.length >= 30) {
    result.quality.needsHumanReview = true
    result.quality.reviewReasons.push('冲突提示已达上限，请逐项核对同名事项')
    return
  }
  result.conflicts.push({
    id, type: 'duplicate', requiresDecision: true, entityTempIds: group.map(t => t.tempId),
    evidenceIds: [...new Set(group.flatMap(t => t.evidenceIds))].slice(0, 20),
    message: '“' + first.title + '”' + (kind === 'repeat'
      ? '有同名建议，请核对适用条件和材料后选择需要的项。'
      : '可能与已有任务重复，请核对后决定是否添加。'),
  })
}

export function flagExistingTasks(result: RecognitionResult, existing: Set<string>) {
  const conflicts = new Map<string, TaskSuggestionV2[]>()
  for (const task of lists(result).flat()) {
    if (!existing.has(task.title)) continue
    task.selected = false
    conflicts.set(task.title, [...(conflicts.get(task.title) ?? []), task])
  }
  for (const group of conflicts.values()) warnGroup(result, group, 'duplicate')
}

// A generated clone with a new ID can only be removed when nothing refers to
// that ID, and the task is identical within the same parent and stage.
export function reviewRepeats(result: RecognitionResult) {
  const groups = lists(result)
  const tasks = groups.flat()
  const byMaterial = new Map(result.materials.map(m => [m.tempId, m.submissionChannel]))
  const inbound = new Set([
    ...tasks.flatMap(t => t.parentTempId ? [...t.dependencyTempIds, t.parentTempId] : t.dependencyTempIds),
    ...result.materials.flatMap(m => m.relatedTaskTempIds),
    ...result.timePoints.flatMap(p => p.relatedTaskTempIds),
    ...result.conflicts.flatMap(c => c.entityTempIds),
  ])
  const times = new Map(result.timePoints.map(point => [point.tempId,
    [point.type, point.normalizedValue ?? point.rawText, point.timezone, point.precision]]))
  const seen = new Map<string, TaskSuggestionV2[]>()
  let count = 0
  for (const group of groups) {
    const exact = new Set<string>()
    const keep: TaskSuggestionV2[] = []
    for (const task of group) {
      const key = JSON.stringify({ ...task, tempId: undefined })
      if (exact.has(key) && !inbound.has(task.tempId)) {
        count++
        continue
      }
      exact.add(key)
      keep.push(task)
      const dates = task.timePointTempIds.map(id => JSON.stringify(times.get(id) ?? id)).sort()
      const channels = [...new Set(task.materialTempIds.map(id => byMaterial.get(id)).filter(Boolean))].sort()
      const subject = JSON.stringify([task.actionVerb, task.actionObject, dates, task.parentTempId, channels])
      if (!task.actionVerb || !task.actionObject) continue
      const prior = seen.get(subject) ?? []
      if (prior.length) {
        count++
        if (prior.some(t => t.selected !== false)) task.selected = false
      }
      prior.push(task)
      seen.set(subject, prior)
    }
    if (group.length !== keep.length) group.splice(0, group.length, ...keep)
  }
  for (const group of seen.values()) {
    if (group.length > 1) warnGroup(result, group, 'repeat')
  }
  if (count) {
    result.quality.duplicateRisk = Math.max(result.quality.duplicateRisk, count / tasks.length)
    result.quality.needsHumanReview = true
    result.quality.reviewReasons.push('通知中有重复或同名事项，请核对选择')
  }
}
