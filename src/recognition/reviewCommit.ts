import { buildDomainCommitPlan, type DomainCommitSelection } from '../domain/v2/domainCommit'
import type { WorkspaceV8 } from '../domain/v2/types'
import type { Event, ExtractionDraft, RecognitionFeedbackRecord } from '../types'
import { pendingEvents } from './eventDisposition'
import { includeConfirmedPrerequisites, reviewDependencyIssues } from './reviewDependencies'
import { isDeadline, isReviewPlaceholder, materialChoices, reviewTaskTimePoints, tasksOf } from './reviewFacts'
import { reviewMilestones } from './reviewMilestones'
import { reviewSelection } from './reviewSelection'
import { isolatedReviewFacts } from './reviewShared'

export { commitDomainPlan } from '../domain/v2/domainCommit'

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
    const [only] = dates
    if (!active.length && dates.length === 1 && only.selected === false && only.normalizedValue && !only.needsConfirmation) {
      return {
        deadlineChoiceId: only.tempId,
        error: '请在时间节点中勾选“' + suggestion.title + '”的截止时间，或编辑任务修改日期。',
      }
    }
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
