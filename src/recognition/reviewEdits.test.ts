import { describe, expect, it } from 'vitest'
import { applyDomainCommitPlan, buildDomainCommitPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import type { WorkspaceV8 } from '../domain/v2/types'
import type { ExtractionDraft } from '../types'
import { buildLocalRecognition } from './pipeline'
import { updateReviewItem } from './reviewEdits'
import { reviewSelection } from './reviewSelection'
import { materialChoices, reviewPlanInput, toggleReviewMaterial } from './reviewState'
import { isRecognitionResult } from './schema'
import type { RecognitionResult } from './types'

const now = '2026-03-08T00:00:00.000Z'
const notice = '请于4月8日17点前提交报名表。使用校外数据的同学还要随表附授权书。答辩由4月10日改至4月12日14点。'

function prepare(content = notice, configure?: (result: RecognitionResult) => void) {
  const result = buildLocalRecognition({
    sourceType: 'text', sourceTitle: '手动粘贴消息', content, projects: [],
    referenceTime: new Date(now), timezone: 'Asia/Shanghai',
  })
  configure?.(result)
  const base = createGoldenWorkspaceV8()
  const workspace: WorkspaceV8 = {
    ...base,
    sources: base.sources.map((entry) => ({ ...entry, status: 'needs_review' })),
    sourceVersions: base.sourceVersions.map((entry) => ({ ...entry, rawText: content })),
    extractionDrafts: [{
      id: 'draft', recognitionRunId: base.recognitionRuns[0].id, status: 'needs_review', result,
      acceptedEntityTempIds: [], rejectedEntityTempIds: [], commitOperationIds: [], createdAt: now, updatedAt: now,
    }],
    projects: [], milestones: [], workPackages: [], tasks: [], materials: [], timePoints: [],
    events: [], evidenceRefs: [], historyRecords: [], reminderRecords: [],
  }
  const draft = workspaceV8ToLegacyView(workspace).drafts[0]
  return { workspace, draft, result, id: draft.items[0].id }
}

function confirm(workspace: WorkspaceV8, draft: ExtractionDraft, singleIndex?: number) {
  const pending = mergeLegacyViewIntoWorkspaceV8(workspace, { ...workspaceV8ToLegacyView(workspace), drafts: [draft] })
  const stored = workspaceV8ToLegacyView(pending).drafts[0]
  expect(isRecognitionResult(stored.recognitionResult)).toBe(true)
  const selection = singleIndex === undefined
    ? reviewSelection(stored.recognitionResult!, stored.items)
    : reviewSelection(stored.recognitionResult!, [stored.items[singleIndex]], 'single')
  const plan = buildDomainCommitPlan(pending, draft.id, selection, now)
  const saved = applyDomainCommitPlan(pending, plan, now)
  return { saved, view: workspaceV8ToLegacyView(saved) }
}

describe('user corrections to unconfirmed recognition facts', () => {
  it('creates a new user-supplied date without inventing a source quote or an hour', () => {
    const { workspace, draft, result, id } = prepare('请提交报名表。')
    const edited = updateReviewItem(draft, id, { deadline: '2026-04-15' }, undefined, now)
    const { saved, view } = confirm(workspace, edited)
    expect(result.timePoints).toEqual([])
    expect(view.tasks[0].deadline).toBe('2026-04-15')
    expect(saved.timePoints).toMatchObject([{ precision: 'date_only', isAllDay: true, needsConfirmation: false, legacyData: { evidenceIds: [] } }])
    expect(saved.evidenceRefs.every((entry) => !entry.quotedText?.includes('2026-04-15'))).toBe(true)
    expect(view.drafts[0].items[0].history).toMatchObject([{ actor: 'user', field: '识别建议' }])
  })

  it.each(['exact', 'vague'] as const)('resolves a deadline of precision %s, preserving its original evidence and the independent event', (precision) => {
    const { workspace, draft, result, id } = prepare(notice, (recognition) => {
      if (precision === 'vague') Object.assign(recognition.timePoints[0], { precision, normalizedValue: null, selected: false, needsConfirmation: true })
    })
    const original = structuredClone(result.timePoints[0])
    const edited = updateReviewItem(draft, id, { deadline: '2026-04-07T12:15' })
    const { saved, view } = confirm(workspace, edited)
    expect(result.timePoints[0]).toEqual(original)
    expect(view.tasks[0].deadline).toBe('2026-04-07T12:15')
    expect(saved.timePoints.find((entry) => entry.taskId === view.tasks[0].id)).toMatchObject({
      rawText: original.rawText, legacyData: { evidenceIds: original.evidenceIds }, precision: 'exact', needsConfirmation: false,
    })
    expect(view.events[0].startAt).toMatch(/^2026-04-12T14:00/)
  })

  it.each(['', '2026-02-30T15:00'])('does not silently retain a selected deadline on clearing or invalid input %s', (deadline) => {
    const { draft, id } = prepare()
    const edited = updateReviewItem(draft, id, { deadline })
    expect(edited.recognitionResult?.timePoints[0]).toMatchObject({
      normalizedValue: null, precision: 'vague', needsConfirmation: true, selected: false,
    })
    expect(edited.items[0].suggestion.deadline).toBe('')
  })

  it('updates the chosen deadline without activating a previously deselected alternative', () => {
    const { workspace, draft, id } = prepare(notice, (result) => {
      const current = result.timePoints[0]
      result.timePoints.unshift({ ...current, tempId: 'earlier', selected: false, needsConfirmation: true })
      result.standaloneTasks[0].timePointTempIds.push('earlier')
    })
    const edited = updateReviewItem(draft, id, { deadline: '2026-04-08T19:00' })
    const { saved } = confirm(workspace, edited)
    const dates = saved.timePoints.filter((entry) => entry.taskId)
    expect(dates).toHaveLength(1)
    expect(dates[0].normalizedValue).toBe('2026-04-08T19:00')
  })

  it('prevents a draft field update from bypassing the domain confirmation path', () => {
    const { draft, id } = prepare()
    expect(updateReviewItem(draft, id, {}, '已确认')).toBe(draft)
    const rejected = updateReviewItem(draft, id, {}, '已拒绝')
    expect(updateReviewItem(rejected, id, { materials: ['新材料'] })).toBe(rejected)
    const reopened = updateReviewItem(rejected, id, {}, '待确认')
    expect(reopened.items[0].history?.map((entry) => entry.action)).toEqual(['rejected', 'reopened'])
  })

  it('adds, renames and removes selected materials without losing optional items or source history', () => {
    const { workspace, draft, id, result } = prepare()
    const initial = structuredClone(result)
    const optional = initial.materials.find((entry) => entry.name === '授权书')!
    const added = updateReviewItem(draft, id, { materials: ['报名表', ' 承诺书 ', '承诺书'] })
    expect(added.items[0].suggestion.materials).toEqual(['报名表', '承诺书'])
    const renamed = updateReviewItem(added, id, { materials: ['报名表', '签章承诺书'] })
    const removed = updateReviewItem(renamed, id, { materials: ['签章承诺书'] })
    expect(result).toEqual(initial)
    expect(removed.recognitionResult?.materials).toContainEqual(optional)
    const { view, saved } = confirm(workspace, removed)
    expect(view.tasks[0].materials.map((entry) => entry.name)).toEqual(['签章承诺书'])
    expect(saved.materials[0].deadlineTimePointId).toBe(saved.timePoints.find((entry) => entry.taskId)?.id)
    expect(saved.materials[0].legacyData?.evidenceIds).toEqual([])
    expect(view.drafts[0].items[0].history).toHaveLength(3)
  })

  it('lets the user opt in to an existing optional item without duplicating it or changing its requirement', () => {
    const { workspace, draft, id } = prepare()
    const edited = updateReviewItem(draft, id, { materials: ['报名表', '授权书'] })
    const { saved } = confirm(workspace, edited)
    expect(saved.materials.map((entry) => [entry.name, entry.required])).toEqual([['报名表', true], ['授权书', false]])
  })

  it('does not reassign the second material to its former deadline on batch confirmation', () => {
    const { workspace, draft } = prepare('4月8日17点提交报名表。4月9日17点上传授权书。', (result) => {
      const [first, second] = result.standaloneTasks
      second.timePointTempIds = [...first.timePointTempIds]
      result.timePoints = result.timePoints.slice(0, 1)
      result.timePoints[0].relatedTaskTempIds.push(second.tempId)
      result.timePoints[0].relatedMaterialTempIds.push(...second.materialTempIds)
    })
    const edited = updateReviewItem(draft, draft.items[1].id, { deadline: '2026-04-09T12:00' })
    const { saved, view } = confirm(workspace, edited)
    for (const task of view.tasks) {
      const point = saved.timePoints.find((entry) => entry.taskId === task.id)!
      const material = saved.materials.find((entry) => entry.relatedTaskIds.includes(task.id))!
      expect(point.relatedMaterialIds).toEqual([material.id])
      expect(material.deadlineTimePointId).toBe(point.id)
    }
  })

  it('keeps the previous draft intact if a pasted materials list cannot fit the result contract', () => {
    const { draft, id } = prepare()
    expect(updateReviewItem(draft, id, { materials: ['表'.repeat(101)] })).toBe(draft)
    expect(updateReviewItem(draft, id, { materials: Array.from({ length: 21 }, (_, index) => `表${index}`) })).toBe(draft)
  })

  it('isolates both alternatives before clearing one task and then switching its shared choice', () => {
    const { workspace, draft, result, id } = prepare('请提交报告或海报（二选一）。请上传报名表。', (result) => {
      const [first, second] = result.standaloneTasks
      second.materialTempIds.push(...first.materialTempIds)
      for (const material of result.materials.filter(m => first.materialTempIds.includes(m.tempId))) {
        material.relatedTaskTempIds.push(second.tempId)
      }
    })
    const chosen = toggleReviewMaterial(draft, result.materials[0].tempId, true)
    const cleared = updateReviewItem(chosen, id, { materials: [] })
    expect(reviewPlanInput(cleared, [], id).error).toMatch(/选一/u)
    expect(reviewPlanInput(cleared, [], draft.items[1].id).error).toBe('')
    const options = materialChoices(cleared, draft.items[0].suggestion.id)[0]
    const switched = toggleReviewMaterial(cleared, options.find(m => m.name === '海报')!.tempId, true)
    expect(switched.items[1]).toEqual(chosen.items[1])
    expect(reviewPlanInput(switched, []).error).toBe('')
    const { view } = confirm(workspace, switched)
    expect(view.tasks.map(task => task.materials.map(m => m.name))).toEqual([['海报'], ['报告', '报名表']])
  })

  it('keeps already committed shared materials and dates unchanged when the remaining task is edited', () => {
    const { workspace, draft } = prepare('4月8日17点提交报名表。4月9日17点上传授权书。', (result) => {
      const [first, second] = result.standaloneTasks
      second.timePointTempIds = [...first.timePointTempIds]
      second.materialTempIds = [...first.materialTempIds]
      result.timePoints = result.timePoints.slice(0, 1)
      result.materials = result.materials.slice(0, 1)
      result.timePoints[0].relatedTaskTempIds.push(second.tempId)
      result.materials[0].relatedTaskTempIds.push(second.tempId)
    })
    const first = confirm(workspace, draft, 0)
    const remaining = first.view.drafts[0]
    // The existing compatibility save increments every material's version
    // even without edits. Compare both paths after the same autosave cycle.
    const withoutEdit = mergeLegacyViewIntoWorkspaceV8(first.saved, first.view)
    const untouched = updateReviewItem(remaining, remaining.items[0].id, { materials: [], deadline: '2026-05-01' })
    expect(untouched).toEqual(remaining)
    const edited = updateReviewItem(remaining, remaining.items[1].id, { materials: ['授权书'], deadline: '2026-04-09T12:00' })
    const second = confirm(first.saved, edited)
    expect(second.saved.materials[0]).toEqual(withoutEdit.materials[0])
    expect(second.saved.timePoints[0]).toEqual(withoutEdit.timePoints[0])
    expect(second.view.tasks[0].materials.map((entry) => entry.name)).toEqual(['报名表'])
    expect(second.view.tasks[1].materials.map((entry) => entry.name)).toEqual(['授权书'])
    expect(second.view.tasks[1].deadline).toBe('2026-04-09T12:00')
    expect(second.saved.materials[1].deadlineTimePointId).toBe(second.saved.timePoints[1].id)
  })
})
