import { describe, expect, it } from 'vitest'
import { applyDomainCommitPlan, buildDomainCommitPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import type { WorkspaceV8 } from '../domain/v2/types'
import type { ExtractionDraft } from '../types'
import { buildLocalRecognition } from './pipeline'
import { updateReviewItem } from './reviewEdits'
import { reviewSelection, tasksOf } from './reviewSelection'
import { isReviewPlaceholder, mergeReviewIssue, mergeReviewItems, splitReviewIssue, splitReviewItem } from './reviewStructure'
import { isRecognitionResult } from './schema'

const now = '2026-03-08T00:00:00.000Z'
const joined = '4月8日17点前提交报名表和授权书。'
const separate = '4月8日17点前提交报名表。4月8日17点前上传授权书。'

function prepare(content = joined) {
  const result = buildLocalRecognition({
    sourceType: 'text', sourceTitle: '匿名通知', content, projects: [],
    referenceTime: new Date(now), timezone: 'Asia/Shanghai',
  })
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
  const draft = workspaceV8ToLegacyView(workspace).drafts[0]
  return { workspace, draft, result, ids: draft.items.map(item => item.id) }
}

function confirm(workspace: WorkspaceV8, draft: ExtractionDraft, single?: number) {
  const pending = mergeLegacyViewIntoWorkspaceV8(workspace, { ...workspaceV8ToLegacyView(workspace), drafts: [draft] })
  const reloaded = workspaceV8ToLegacyView(pending).drafts[0]
  expect(isRecognitionResult(reloaded.recognitionResult)).toBe(true)
  const selection = single === undefined
    ? reviewSelection(reloaded.recognitionResult!, reloaded.items)
    : reviewSelection(reloaded.recognitionResult!, [reloaded.items[single]], 'single')
  const plan = buildDomainCommitPlan(pending, draft.id, selection, now)
  const saved = applyDomainCommitPlan(pending, plan, now)
  expect(applyDomainCommitPlan(saved, plan, now)).toBe(saved)
  return { saved, view: workspaceV8ToLegacyView(saved) }
}

describe('changing the structure of unconfirmed recognition tasks', () => {
  it('splits material links and independently editable deadlines through reload and successive confirmations', () => {
    const { workspace, draft, ids } = prepare()
    const original = structuredClone(draft)
    expect(splitReviewIssue(draft, ids[0])).toBeNull()
    const split = splitReviewItem(draft, ids[0], now)
    expect(draft).toEqual(original)
    expect(split.items.map(item => item.suggestion.materials)).toEqual([['报名表'], ['授权书']])
    const [left, right] = tasksOf(split.recognitionResult!)
    expect(right.tempId).toBe(split.items[1].suggestion.id)
    expect(left.timePointTempIds[0]).not.toBe(right.timePointTempIds[0])
    expect(right.evidenceIds).toEqual(left.evidenceIds)
    const edited = updateReviewItem(split, split.items[1].id, { deadline: '2026-04-09T12:00' }, undefined, now)
    const first = confirm(workspace, edited, 0)
    expect(first.view.drafts[0].items.map(item => item.status)).toEqual(['已确认', '待确认'])
    const { saved, view } = confirm(first.saved, first.view.drafts[0], 1)
    expect(view.tasks.map(task => [task.title, task.deadline, task.materials.map(m => m.name)])).toEqual([
      ['提交报名表', '2026-04-08T17:00:00+08:00', ['报名表']], ['提交授权书', '2026-04-09T12:00', ['授权书']],
    ])
    expect(saved.materials.map(m => m.deadlineTimePointId)).toEqual(saved.timePoints.map(t => t.id))
    expect(view.drafts[0].items[1].history?.[0].action).toBe('split')
  })

  it('preserves the rest of a list and its work package, with collision-free IDs for repeated splits', () => {
    const { draft, result, ids } = prepare('4月8日17点前提交报名表、授权书和成绩单。')
    result.milestones = [{
      tempId: 'm', title: '材料提交', objective: '', order: 1, evidenceIds: [], tasks: [],
      workPackages: [{ tempId: 'wp', title: '附件', objective: '', order: 1, evidenceIds: [], tasks: result.standaloneTasks }],
    }]
    result.standaloneTasks = []
    const once = splitReviewItem(draft, ids[0], now)
    const twice = splitReviewItem(once, once.items[1].id, now)
    const tasks = twice.recognitionResult!.milestones[0].workPackages[0].tasks
    expect(tasks.map(task => task.title)).toEqual(['提交报名表', '提交授权书', '提交成绩单'])
    expect(new Set(tasks.map(task => task.tempId)).size).toBe(3)
    expect(new Set(twice.items.map(item => item.id)).size).toBe(3)
  })

  it('never preselects an invented step or duplicates original materials into it', () => {
    const { workspace, draft, ids } = prepare('4月8日17点前提交课程报告。')
    const split = splitReviewItem(draft, ids[0], now)
    expect(isReviewPlaceholder(split.items[1])).toBe(true)
    expect(split.items[1]).toMatchObject({ selected: false, suggestion: { materials: [] } })
    expect(tasksOf(split.recognitionResult!)[1]).toMatchObject({ selected: false, inferenceLevel: 'optional_suggestion' })
    expect(confirm(workspace, split).saved.tasks).toHaveLength(1)
  })

  it('merges evidence, materials and one matching deadline without silently committing the rejected item', () => {
    const { workspace, draft, ids } = prepare(separate)
    const original = structuredClone(draft)
    expect(mergeReviewIssue(draft, ids[1], ids[0])).toBeNull()
    const merged = mergeReviewItems(draft, ids[1], ids[0], now)
    expect(draft).toEqual(original)
    const { saved, view } = confirm(workspace, merged)
    expect(view.drafts[0].items.map(item => item.status)).toEqual(['已确认', '已拒绝'])
    expect(view.tasks).toHaveLength(1)
    expect(view.tasks[0].materials.map(item => item.name)).toEqual(['报名表', '授权书'])
    expect(saved.timePoints).toHaveLength(1)
    expect(saved.materials.every(m => m.deadlineTimePointId === saved.timePoints[0].id)).toBe(true)
    expect(saved.evidenceRefs).toHaveLength(2)
    expect(saved.tasks[0].legacyData?.evidenceIds).toHaveLength(2)
    expect(view.drafts[0].items[0].history?.some(entry => entry.action === 'merged')).toBe(true)
  })

  it('blocks unequal deadlines or a dependency without changing the draft', () => {
    const { draft, ids } = prepare('4月8日17点前提交报名表。4月9日12点前上传授权书。')
    expect(mergeReviewIssue(draft, ids[1], ids[0])).toContain('截止')
    expect(mergeReviewItems(draft, ids[1], ids[0])).toBe(draft)
    const other = prepare(separate)
    const [a, b] = tasksOf(other.result)
    b.dependencyTempIds.push(a.tempId)
    expect(mergeReviewIssue(other.draft, other.ids[0], other.ids[1])).toContain('依赖')
  })

  it('does not split or merge an already confirmed task', () => {
    const { draft, ids } = prepare(separate)
    draft.items[0].status = '已确认'
    expect(splitReviewItem(draft, ids[0])).toBe(draft)
    expect(mergeReviewItems(draft, ids[1], ids[0])).toBe(draft)
    expect(mergeReviewItems(draft, ids[0], ids[1])).toBe(draft)
  })

  it('protects archived drafts and does not promote an unticked conditional action into a required one', () => {
    const { draft, result, ids } = prepare(separate)
    const archived = { ...draft, workflowStatus: 'archived' as const }
    expect(mergeReviewItems(archived, ids[1], ids[0])).toBe(archived)
    expect(splitReviewItem(archived, ids[1])).toBe(archived)
    tasksOf(result)[1].selected = false
    draft.items[1].selected = false
    expect(mergeReviewIssue(draft, ids[1], ids[0])).toContain('勾选')
    expect(mergeReviewItems(draft, ids[1], ids[0])).toBe(draft)
  })

  it('does not split a conjunction within one named document', () => {
    const { draft, ids } = prepare('4月8日17点前提交报告。')
    draft.items[0].suggestion.title = '提交世界和平研究报告'
    draft.items[0].suggestion.materials = ['世界和平研究报告']
    const split = splitReviewItem(draft, ids[0])
    expect(split.items[0].suggestion.title).toBe('提交世界和平研究报告')
    expect(isReviewPlaceholder(split.items[1])).toBe(true)
  })
})
