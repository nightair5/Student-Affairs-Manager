import { buildDomainCommitPlan, type DomainCommitSelection } from '../domain/v2/domainCommit'
import { pendingEvents } from './eventDisposition'
export { ignoredEvents, pendingEvents, setEventDisposition } from './eventDisposition'
import { setReviewMaterial } from './reviewMaterials'
export { setTaskSelection } from './reviewMaterials'
import { manualEntryFields } from './manualEntry'
import { includeConfirmedPrerequisites, reviewDependencyIssues } from './reviewDependencies'
import { reviewMilestones } from './reviewMilestones'
import { isolatedReviewFacts } from './reviewShared'
import { isReviewPlaceholder } from './reviewStructure'
import type { ExtractionDraft as PersistedDraft, WorkspaceV8 } from '../domain/v2/types'
import type { DraftItem, Event, ExtractionDraft, RecognitionFeedbackRecord, Task } from '../types'
import { isDeadline, reviewSelection, reviewTaskTimePoints, tasksOf } from './reviewSelection'

// This adapter reads the original decision only for items without a saved user
// choice. It never rebuilds independent v8 facts from the review form.
export function reviewDraft(
  draft: ExtractionDraft, persisted?: PersistedDraft, feedback: RecognitionFeedbackRecord[] = [], savedEvents?: Event[],
): ExtractionDraft {
  const result = draft.recognitionResult
  if (!result || !persisted) return draft
  const recorded = persisted.legacyData?.v7Record
  const previous = recorded && typeof recorded === 'object' && !Array.isArray(recorded) && Array.isArray(recorded.items)
    ? recorded.items : []
  const choices = new Set(previous.flatMap(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.selected !== 'boolean') return []
    return [item.id]
  }))
  const tasks = new Map(tasksOf(result).map(task => [task.tempId, task]))
  const manual = manualEntryFields(result)
  const items = draft.items.map((item): DraftItem => {
    const task = tasks.get(item.suggestion.id)
    if (!task) return item
    const reopened = item.status === '已拒绝'
      && item.history?.filter(entry => entry.field === '确认状态').at(-1)?.action === 'reopened'
    const refs = result.evidence.filter(ref => task.evidenceIds.includes(ref.id))
    return {
      ...item, status: reopened ? '待确认' : item.status,
      selected: choices.has(item.id) ? item.selected : task.selected !== false && task.inferenceLevel === 'explicit',
      suggestion: { ...item.suggestion, ...(!choices.has(item.id) && manual), evidenceRefs: refs },
    }
  })
  // Hydrate saved choices even for older archived drafts, but never reopen
  // them until the student requests it.
  if (persisted.status === 'archived') return { ...draft, items }
  const pendingEvent = pendingEvents(draft, savedEvents ?? [], feedback)
    .some(event => savedEvents !== undefined || !persisted.acceptedEntityTempIds.includes(event.tempId))
  const pending = items.some(item => item.status === '待确认') || pendingEvent
  const accepted = persisted.acceptedEntityTempIds.length > 0
  const status = pending ? (accepted ? '部分确认' : '待确认')
    : accepted ? '已确认' : items.length || result.events.length ? '已拒绝' : draft.status
  return { ...draft, items, status }
}

export function reviewTask(task: Task, saved?: WorkspaceV8['tasks'][number]): Task {
  const legacy = saved?.legacyData
  const recorded = legacy?.v7Record
  if (recorded && typeof recorded === 'object' && !Array.isArray(recorded)
    && Array.isArray(recorded.history) && recorded.history.some(change => change && typeof change === 'object'
      && !Array.isArray(change) && change.field === '优先级')) {
    if (recorded.priority === '高' || recorded.priority === '中' || recorded.priority === '低') {
      return { ...task, priority: recorded.priority }
    }
  }
  const priority = legacy?.priority ?? legacy?.prioritySuggestion
  if (priority === 'urgent' || priority === 'high') return { ...task, priority: '高' }
  if (priority === 'low') return { ...task, priority: '低' }
  return task
}

export function materialChoices(draft: ExtractionDraft, taskId: string) {
  const result = draft.recognitionResult
  if (!result) return []
  return result.ambiguities.filter(entry => entry.field === '材料选择').flatMap(entry => {
    const choices = result.materials.filter(material => material.relatedTaskTempIds.includes(taskId)
      && !material.required && material.evidenceIds.some(id => entry.evidenceIds.includes(id)))
    return choices.length > 1 ? [choices] : []
  })
}

export function toggleReviewMaterial(draft: ExtractionDraft, tempId: string, selected: boolean) {
  const active = draft.items.filter(item => item.status === '待确认' && item.selected !== false)
  const group = active.flatMap(item => materialChoices(draft, item.suggestion.id))
    .find(choices => choices.some(material => material.tempId === tempId))
  const now = new Date().toISOString()
  const changed = setReviewMaterial(draft, tempId, selected, now)
  if (!group || !selected || changed === draft) return changed
  return group.reduce((current, option) => option.tempId === tempId ? current
    : setReviewMaterial(current, option.tempId, false, now), changed)
}

export function reviewPlanInput(
  draft: ExtractionDraft, events: Event[], itemId?: string, feedback: RecognitionFeedbackRecord[] = [],
) {
  const result = draft.recognitionResult
  if (!result) return { error: '当前草稿还没有可用的识别结果。' }
  const items = itemId ? draft.items.filter(item => item.id === itemId) : draft.items
  const wanted = items.filter(item => item.status === '待确认' && item.selected !== false)
  const remaining = pendingEvents(draft, events, feedback)
  const selection = reviewSelection({ ...result, events: remaining }, items, itemId ? 'single' : 'batch')
  selection.rejectedTempIds = draft.items.filter(item => item.status === '已拒绝').map(item => item.suggestion.id)
  if (itemId && !wanted.length) return { error: '请先勾选需要加入的任务。' }
  if (wanted.length !== selection.taskTempIds.length) return { error: '有任务与原识别结果不一致，请重新核对后再添加。' }
  const issue = reviewDependencyIssues(draft, selection.taskTempIds)[0]
  if (issue) return { error: issue.message }
  if (wanted.some(isReviewPlaceholder)) return { error: '请先填写补充步骤的名称和动作。' }
  for (const { suggestion } of wanted) {
    if (!suggestion.title.trim() || !suggestion.nextAction.trim()) return { error: '请填写任务名称和下一步动作。' }
    if (!Number.isInteger(suggestion.estimatedMinutes) || suggestion.estimatedMinutes < 5 || suggestion.estimatedMinutes > 10080) {
      return { error: '预计耗时应为 5 到 10080 分钟。' }
    }
    for (const group of materialChoices(draft, suggestion.id)) {
      if (group.filter(material => selection.materialTempIds.includes(material.tempId)).length !== 1) {
        return { error: '“' + suggestion.title + '”请从' + group.map(material => material.name).join('、') + '中选一项。' }
      }
    }
    const dates = reviewTaskTimePoints(result, suggestion.id).filter(isDeadline)
    const active = dates.filter(point => selection.timePointTempIds.includes(point.tempId))
    if (dates.length && (!active.length || active.some(point => !point.normalizedValue || point.needsConfirmation))) {
      return { error: '请编辑“' + suggestion.title + '”的截止时间，或先取消勾选该任务。' }
    }
    if (suggestion.deadline && !dates.length) return { error: '“' + suggestion.title + '”的截止时间尚未关联，请重新填写。' }
  }
  if (!itemId && remaining.some(event => (event.selected ?? event.inferenceLevel === 'explicit')
    && !selection.eventTempIds.includes(event.tempId))) {
    return { error: '请检查已选活动的起止时间，时间待定的活动可先取消勾选。' }
  }
  return { selection, error: '' }
}

// Only adjust the grouping supplied to the plan builder. Keeping the original
// draft intact lets a later selection use its own project and stage decision.
export function buildReviewPlan(canonical: WorkspaceV8, draftId: string, intent: DomainCommitSelection) {
  const { workspace, selection: requested } = isolatedReviewFacts(canonical, draftId, intent)
  const selection = includeConfirmedPrerequisites(workspace, draftId, requested)
  const draft = workspace.extractionDrafts.find(candidate => candidate.id === draftId)
  const result = draft?.result
  if (!result) return buildDomainCommitPlan(workspace, draftId, selection)
  const { decision, matchedProjectId } = result.projectMatch
  const suggested = 'project:' + draftId + ':suggested'
  const reuse = decision === 'new_project' && workspace.projects.some(project => project.id === suggested)
  const projectId = decision === 'existing_project' ? matchedProjectId
    : decision === 'new_project' && (requested.taskTempIds.length || reuse) ? suggested : null
  if (decision === 'existing_project' && !projectId) return buildDomainCommitPlan(workspace, draftId, selection)
  const grouped = reuse
    ? { ...result, projectMatch: { ...result.projectMatch, decision: 'existing_project' as const, matchedProjectId: suggested } }
    : result
  const planResult = projectId
    ? reviewMilestones(workspace, draftId, projectId, grouped, requested, selection)
    : { ...result, projectMatch: { ...result.projectMatch, decision: 'standalone_task' as const, matchedProjectId: null },
        standaloneTasks: tasksOf(result), milestones: [] }
  return buildDomainCommitPlan({
    ...workspace,
    extractionDrafts: workspace.extractionDrafts.map(item => item === draft ? { ...item, result: planResult } : item),
  }, draftId, selection)
}
