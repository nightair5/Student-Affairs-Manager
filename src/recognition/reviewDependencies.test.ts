import { describe, expect, it } from 'vitest'
import { applyDomainCommitPlan, buildDomainCommitPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import type { WorkspaceV8 } from '../domain/v2/types'
import { buildLocalRecognition } from './pipeline'
import { clearReviewDependency, includeConfirmedPrerequisites, reviewDependencyIssues } from './reviewDependencies'
import { reviewSelection, tasksOf } from './reviewSelection'

const now = '2026-03-08T00:00:00.000Z'
const later = '2026-03-09T08:30:00.000Z'

function prepare() {
  const content = '4月8日17点提交报名表。4月9日17点上传授权书。4月10日17点上传作品。4月12日14点参加答辩。'
  const result = buildLocalRecognition({
    sourceType: 'text', sourceTitle: '手动粘贴消息', content, projects: [],
    referenceTime: new Date(now), timezone: 'Asia/Shanghai',
  })
  const [first, second, third] = tasksOf(result)
  second.dependencyTempIds = [first.tempId]
  const base = createGoldenWorkspaceV8()
  const workspace: WorkspaceV8 = {
    ...base,
    sources: base.sources.map(source => ({ ...source, status: 'needs_review' })),
    sourceVersions: base.sourceVersions.map(version => ({ ...version, rawText: content })),
    extractionDrafts: [{
      id: 'review', recognitionRunId: base.recognitionRuns[0].id, status: 'needs_review', result,
      acceptedEntityTempIds: [], rejectedEntityTempIds: [], commitOperationIds: [], createdAt: now, updatedAt: now,
    }],
    projects: [], milestones: [], workPackages: [], tasks: [], materials: [], timePoints: [],
    events: [], evidenceRefs: [], historyRecords: [], reminderRecords: [],
  }
  const view = workspaceV8ToLegacyView(workspace)
  const draft = view.drafts[0]
  return { workspace, view, draft, result, first, second, third }
}

describe('reviewing prerequisite tasks before confirmation', () => {
  it('distinguishes single and batch selections, shows the edited prerequisite name and never removes a valid link', () => {
    const { workspace, draft, result, first, second } = prepare()
    draft.items[0].suggestion.title = '补齐并提交报名表'
    expect(reviewDependencyIssues(draft)).toEqual([])
    expect(reviewDependencyIssues(draft, [second.tempId])).toMatchObject([{
      kind: 'unselected', message: expect.stringContaining('补齐并提交报名表'), clearable: false,
    }])
    draft.items[0].selected = false
    expect(reviewDependencyIssues(draft)).toMatchObject([{ kind: 'unselected', dependencyTempId: first.tempId }])
    const selection = reviewSelection(result, draft.items)
    expect(includeConfirmedPrerequisites(workspace, draft.id, selection)).toEqual(selection)
    expect(() => buildDomainCommitPlan(workspace, draft.id, selection)).toThrow('DOMAIN_COMMIT_DEPENDENCY_REQUIRED')
    draft.items[0].status = '已拒绝'
    expect(reviewDependencyIssues(draft)).toMatchObject([{ kind: 'rejected', clearable: false }])
    const blocked = clearReviewDependency(draft, draft.items[1].id, first.tempId, later)
    expect(blocked.draft).toBe(draft)
    expect(blocked.feedback).toBeUndefined()
    expect(blocked.error).toBeTruthy()
    draft.items[1].selected = false
    expect(reviewDependencyIssues(draft)).toEqual([])
  })

  it('explains non-task targets by role and requires a separate explicit choice for each unresolved link', () => {
    const { draft, result, first, second } = prepare()
    result.milestones.push({ tempId: 'stage', title: '初评', objective: '初评', order: 1, tasks: [], workPackages: [], evidenceIds: [] })
    second.dependencyTempIds.push('missing', result.events[0].tempId, result.timePoints[0].tempId, 'stage', result.materials[0].tempId)
    const before = structuredClone(draft)
    const issues = reviewDependencyIssues(draft)
    expect(issues).toHaveLength(5)
    expect(issues.map(issue => issue.message)).toEqual(['找不到', '活动', '时间', '阶段', '材料'].map(text => expect.stringContaining(text)))
    expect(issues.every(issue => issue.kind === 'invalid' && issue.clearable)).toBe(true)
    expect(draft).toEqual(before)
    const removed = clearReviewDependency(draft, draft.items[1].id, 'missing', later)
    expect(removed.error).toBe('')
    expect(reviewDependencyIssues(removed.draft)).toHaveLength(4)
    expect(tasksOf(removed.draft.recognitionResult!)[1].dependencyTempIds).toEqual([first.tempId, ...second.dependencyTempIds.slice(2)])
    expect(draft).toEqual(before)
    const stale = clearReviewDependency(removed.draft, draft.items[1].id, 'missing', later)
    expect(stale.error).toBeTruthy()
    expect(stale.draft).toBe(removed.draft)
    expect(stale.feedback).toBeUndefined()
  })

  it('keeps the original and corrected links, feedback and valid task ordering through save, commit and readback', () => {
    const { workspace, view, draft, result, first, second } = prepare()
    second.dependencyTempIds.push(result.events[0].tempId)
    const selection = reviewSelection(result, draft.items)
    expect(() => buildDomainCommitPlan(workspace, draft.id, selection)).toThrow('DOMAIN_COMMIT_DEPENDENCY_REQUIRED')
    const [issue] = reviewDependencyIssues(draft)
    const edited = clearReviewDependency(draft, issue.itemId, issue.dependencyTempId, later)
    expect(edited.feedback).toMatchObject({ draftId: draft.id, action: 'modified', createdAt: later })
    const saved = mergeLegacyViewIntoWorkspaceV8(workspace, { ...view, drafts: [edited.draft], recognitionFeedback: [edited.feedback!] })
    const checked = workspaceV8ToLegacyView(saved).drafts[0]
    expect(reviewDependencyIssues(checked)).toEqual([])
    const plan = buildDomainCommitPlan(saved, draft.id, reviewSelection(checked.recognitionResult!, checked.items), later)
    const committed = applyDomainCommitPlan(saved, plan, later)
    const read = workspaceV8ToLegacyView(committed)
    expect(read.drafts[0].items[1].history).toMatchObject([{
      actor: 'user', changedAt: later, before: JSON.stringify(second.dependencyTempIds), after: JSON.stringify([first.tempId]),
    }])
    expect(read.recognitionFeedback).toEqual([edited.feedback])
    expect(committed.tasks[1].dependencyIds).toEqual([committed.tasks[0].id])
    expect(read.events).toHaveLength(1)
    expect(applyDomainCommitPlan(committed, plan, later)).toBe(committed)
  })

  it('never clears a parent relation or modifies a closed or confirmed suggestion', () => {
    const { draft, first, second } = prepare()
    second.dependencyTempIds = []
    second.parentTempId = first.tempId
    expect(reviewDependencyIssues(draft, [second.tempId])).toMatchObject([{ kind: 'unselected', clearable: false }])
    second.parentTempId = 'dangling'
    expect(reviewDependencyIssues(draft)).toMatchObject([{ kind: 'invalid', clearable: false }])
    expect(clearReviewDependency(draft, draft.items[1].id, 'dangling').draft).toBe(draft)
    second.parentTempId = null
    second.dependencyTempIds = ['dangling']
    const archived = { ...draft, workflowStatus: 'archived' as const }
    expect(clearReviewDependency(archived, draft.items[1].id, 'dangling').draft).toBe(archived)
    draft.items[1].status = '已确认'
    expect(clearReviewDependency(draft, draft.items[1].id, 'dangling').draft).toBe(draft)
  })

  it('references a confirmed task without recreating its original time, material, edits or creation history', () => {
    const { workspace, draft, result, first, second } = prepare()
    const initial = reviewSelection(result, [draft.items[0]], 'single')
    const saved = applyDomainCommitPlan(workspace, buildDomainCommitPlan(workspace, draft.id, initial, now), now)
    Object.assign(saved.tasks[0], { title: '已交回报名表', status: 'completed', version: 3 })
    Object.assign(saved.materials[0], { name: '修订报名表', status: 'ready' })
    saved.timePoints[0].rawText = '核对后的截止时间'
    const original = structuredClone(saved)
    const updated = workspaceV8ToLegacyView(saved).drafts[0]
    const selection = reviewSelection(result, [updated.items[1]], 'single')
    expect(reviewDependencyIssues(updated, selection.taskTempIds)).toEqual([])
    expect(() => buildDomainCommitPlan(saved, draft.id, selection, later)).toThrow('DOMAIN_COMMIT_DEPENDENCY_REQUIRED')
    const included = includeConfirmedPrerequisites(saved, draft.id, selection)
    expect(selection.taskTempIds).toEqual([second.tempId])
    expect(included).toEqual({ ...selection, taskTempIds: [second.tempId, first.tempId] })
    const plan = buildDomainCommitPlan(saved, draft.id, included, later)
    expect(plan.create.materials.map(item => item.id)).not.toContain(saved.materials[0].id)
    expect(plan.create.timePoints.map(item => item.id)).not.toContain(saved.timePoints[0].id)
    const committed = applyDomainCommitPlan(saved, plan, later)
    expect(committed.tasks).toHaveLength(2)
    expect(committed.tasks[1].dependencyIds).toEqual([saved.tasks[0].id])
    expect(committed.tasks[0]).toEqual(original.tasks[0])
    expect(committed.materials[0]).toEqual(original.materials[0])
    expect(committed.timePoints[0]).toEqual(original.timePoints[0])
    expect(committed.historyRecords.filter(row => row.entityId === saved.tasks[0].id)).toEqual(
      original.historyRecords.filter(row => row.entityId === saved.tasks[0].id),
    )
    expect(committed.historyRecords).toEqual(expect.arrayContaining(original.historyRecords))
    expect(applyDomainCommitPlan(committed, plan, later)).toBe(committed)
    expect(saved).toEqual(original)
  })

  it('follows confirmed ancestors and dependencies transitively and requires both acceptance and a real task in this draft', () => {
    const { workspace, draft, result, first, second, third } = prepare()
    third.parentTempId = second.tempId
    third.hierarchyType = 'subtask'
    const initial = reviewSelection(result, draft.items.slice(0, 2))
    const saved = applyDomainCommitPlan(workspace, buildDomainCommitPlan(workspace, draft.id, initial, now), now)
    const selection = reviewSelection(result, [draft.items[2]], 'single')
    const included = includeConfirmedPrerequisites(saved, draft.id, selection)
    expect(included.taskTempIds).toEqual([third.tempId, second.tempId, first.tempId])
    const committed = applyDomainCommitPlan(saved, buildDomainCommitPlan(saved, draft.id, included, later), later)
    expect(committed.tasks[2].parentTaskId).toBe(committed.tasks[1].id)
    const wrongDraft = { ...saved, tasks: saved.tasks.map(task => ({ ...task, id: task.id.replace('review', 'old') })) }
    expect(includeConfirmedPrerequisites(wrongDraft, draft.id, selection)).toEqual(selection)
    saved.extractionDrafts[0].acceptedEntityTempIds = []
    expect(includeConfirmedPrerequisites(saved, draft.id, selection)).toEqual(selection)
  })
})
