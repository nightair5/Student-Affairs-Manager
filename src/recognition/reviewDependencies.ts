import type { DomainCommitSelection } from '../domain/v2/domainCommit'
import type { WorkspaceV8 } from '../domain/v2/types'
import type { ExtractionDraft, RecognitionFeedbackRecord } from '../types'
import { tasksOf } from './reviewSelection'
import type { RecognitionResult } from './types'

export interface ReviewDependencyIssue {
  itemId: string
  taskTempId: string
  dependencyTempId: string
  kind: 'invalid' | 'unselected' | 'rejected'
  message: string
  clearable: boolean
}

function otherTarget(result: RecognitionResult, id: string) {
  const event = result.events.find(entry => entry.tempId === id)
  if (event) return '活动“' + event.title + '”'
  const point = result.timePoints.find(entry => entry.tempId === id)
  if (point) return '时间“' + point.rawText + '”'
  const material = result.materials.find(entry => entry.tempId === id)
  if (material) return '材料“' + material.name + '”'
  const stage = result.milestones.find(entry => entry.tempId === id)
  if (stage) return '阶段“' + stage.title + '”'
  const group = result.milestones.flatMap(stage => stage.workPackages).find(entry => entry.tempId === id)
  if (group) return '工作包“' + group.title + '”'
  return ''
}

export function reviewDependencyIssues(draft: ExtractionDraft, taskTempIds?: string[]): ReviewDependencyIssue[] {
  const result = draft.recognitionResult
  if (!result) return []
  const tasks = tasksOf(result)
  const selected = new Set(taskTempIds ?? draft.items
    .filter(item => item.status === '待确认' && item.selected !== false).map(item => item.suggestion.id))
  const issues: ReviewDependencyIssue[] = []
  for (const item of draft.items) {
    const taskTempId = item.suggestion.id
    if (item.status !== '待确认' || !selected.has(taskTempId)) continue
    const task = tasks.find(candidate => candidate.tempId === taskTempId)
    if (!task) continue
    const targets = new Set(task.dependencyTempIds)
    if (task.parentTempId) targets.add(task.parentTempId)
    for (const dependencyTempId of targets) {
      const link = { itemId: item.id, taskTempId, dependencyTempId, clearable: false }
      const parent = task.parentTempId === dependencyTempId
      const relation = parent ? '上级任务' : '前置任务'
      const prefix = '“' + item.suggestion.title + '”的' + relation
      const matches = tasks.filter(candidate => candidate.tempId === dependencyTempId)
      const target = draft.items.find(candidate => candidate.suggestion.id === dependencyTempId)
      if (!matches.length && !target) {
        const other = otherTarget(result, dependencyTempId)
        const message = (other ? prefix + '误指向了' + other : '找不到' + prefix) + '，请核对原文。'
        issues.push({ ...link, kind: 'invalid', message, clearable: !parent })
      } else if (matches.length !== 1 || !target || dependencyTempId === taskTempId) {
        issues.push({ ...link, kind: 'invalid', message: prefix + '关联异常，请核对原文后重新整理。' })
      } else if (target.status === '已拒绝') {
        issues.push({ ...link, kind: 'rejected', message: prefix + '“' + target.suggestion.title + '”已被拒绝，请先核对或暂不加入此项。' })
      } else if (target.status !== '已确认' && !selected.has(dependencyTempId)) {
        issues.push({ ...link, kind: 'unselected', message: prefix + '“' + target.suggestion.title + '”尚未加入，请先加入或一起勾选确认。' })
      }
    }
  }
  return issues
}

// Only called from the user's explicit correction action. Recheck the latest
// graph so that a stale click cannot remove a valid or already confirmed link.
export function clearReviewDependency(
  draft: ExtractionDraft, itemId: string, dependencyTempId: string, now = new Date().toISOString(),
): { draft: ExtractionDraft; feedback?: RecognitionFeedbackRecord; error: string } {
  const item = draft.items.find(candidate => candidate.id === itemId)
  const unavailable = { draft, error: '该关联已变化或无法解除，请重新核对。' }
  if (!item || item.status !== '待确认' || !draft.recognitionResult || draft.workflowStatus === 'archived') return unavailable
  const taskId = item.suggestion.id
  if (!reviewDependencyIssues(draft, [taskId]).some(issue => issue.itemId === itemId
    && issue.dependencyTempId === dependencyTempId && issue.clearable)) return unavailable
  const result = structuredClone(draft.recognitionResult)
  const matches = tasksOf(result).filter(task => task.tempId === taskId)
  if (matches.length !== 1) return unavailable
  const task = matches[0]
  const before = JSON.stringify(task.dependencyTempIds)
  task.dependencyTempIds = task.dependencyTempIds.filter(id => id !== dependencyTempId)
  const history = item.history ?? []
  const id = itemId + '-dependency-' + history.length
  return {
    draft: {
      ...draft, recognitionResult: result, updatedAt: now,
      items: draft.items.map(candidate => candidate !== item ? candidate : {
        ...item, updatedAt: now, history: [...history, {
          id, field: '前置任务', actor: 'user', entityType: 'draft', entityId: item.id, action: 'modified',
          before, after: JSON.stringify(task.dependencyTempIds), changedAt: now,
        }],
      }),
    },
    feedback: {
      id: 'feedback:' + id, draftId: draft.id, action: 'modified', createdAt: now,
      originalKind: 'task:' + taskId + ':dependency:' + dependencyTempId, correctedKind: 'removed_unresolved_dependency',
    },
    error: '',
  }
}

// Domain plans require every prerequisite in the selection, even after a
// partial commit. Reuse only IDs proven to exist in this exact draft. Never
// reselect their time points, materials, events or review-form overrides.
export function includeConfirmedPrerequisites(
  workspace: WorkspaceV8, draftId: string, selection: DomainCommitSelection,
): DomainCommitSelection {
  const draft = workspace.extractionDrafts.find(candidate => candidate.id === draftId)
  if (!draft?.result || !draft.acceptedEntityTempIds.length) return selection
  const accepted = new Set(draft.acceptedEntityTempIds)
  const stored = new Set(workspace.tasks.map(task => task.id))
  const tasks = new Map(tasksOf(draft.result).map(task => [task.tempId, task]))
  const selected = new Set(selection.taskTempIds)
  // Set iteration visits newly included ancestors and terminates on repeats.
  for (const id of selected) {
    const task = tasks.get(id)
    if (!task) continue
    for (const target of [task.parentTempId, ...task.dependencyTempIds]) {
      if (target && tasks.has(target) && accepted.has(target) && stored.has('task:' + draftId + ':' + target)) selected.add(target)
    }
  }
  return { ...selection, taskTempIds: [...selected] }
}
