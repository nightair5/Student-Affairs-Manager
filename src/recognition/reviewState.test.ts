import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { applyDomainCommitPlan, buildDomainCommitPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import type { WorkspaceV8 } from '../domain/v2/types'
import { updateDraftItem } from '../lib/workspace'
import { updateReviewItem } from './reviewEdits'
import { splitReviewItem } from './reviewStructure'
import { buildReviewPlan, reviewDraft, reviewPlanInput, reviewTask, setTaskSelection } from './reviewState'

const now = '2026-03-08T00:00:00.000Z'
const notice = '请于 4 月 8 日 17 点前提交报名表。使用校外数据的同学还要另于 4 月 9 日 12 点前上传授权书。答辩由 4 月 10 日改至 4 月 12 日 14 点，学院将在会后统一审核。'

function setup(content = notice): WorkspaceV8 {
  const base = createGoldenWorkspaceV8()
  const result = buildLocalRecognition({ sourceTitle: '手动粘贴消息', sourceType: 'text', content, projects: [], timezone: 'Asia/Shanghai', referenceTime: new Date(now) })
  return {
    ...base,
    sourceVersions: base.sourceVersions.map(version => ({ ...version, rawText: content })),
    extractionDrafts: [{ id: 'draft', status: 'needs_review', recognitionRunId: base.recognitionRuns[0].id, result,
      acceptedEntityTempIds: [], rejectedEntityTempIds: [], commitOperationIds: [], createdAt: now, updatedAt: now }],
    tasks: [], events: [], timePoints: [], materials: [], historyRecords: [], evidenceRefs: [], reminderRecords: [], projects: [], milestones: [], workPackages: [],
  }
}

function load(workspace: WorkspaceV8) {
  const saved = workspaceV8ToLegacyView(workspace)
  const draft = reviewDraft(saved.drafts[0], workspace.extractionDrafts[0])
  return { ...saved, drafts: [draft] }
}

describe('E2 confirmation and readback use the same selected entities', () => {
  it('preserves explicit choices, pending conditions, raw quotes and independent event endpoints', () => {
    const base = setup()
    const saved = load(base)
    const draft = saved.drafts[0]
    expect(draft.items.map(item => item.selected)).toEqual([true, false])
    expect(draft.items[0].suggestion.evidenceRefs?.[0].quote).toContain('提交报名表')
    const batch = reviewPlanInput(draft, saved.events)
    expect(batch.error).toBe('')
    const seen = applyDomainCommitPlan(base, buildDomainCommitPlan(base, draft.id, batch.selection!, now), now)
    const after = load(seen)
    expect(after.tasks.map(t => t.title)).toEqual(['提交报名表'])
    expect(after.events.map(e => e.title)).toEqual(['答辩'])
    expect(after.drafts[0].items.map(t => t.status)).toEqual(['已确认', '待确认'])
    const enabled = setTaskSelection(after.drafts[0], draft.items[1].id, true)
    const restored = load(mergeLegacyViewIntoWorkspaceV8(seen, { ...after, drafts: [enabled] }))
    const next = reviewPlanInput(restored.drafts[0], restored.events)
    expect(next.selection?.eventTempIds).toEqual([])
    expect(next.selection?.materialTempIds).toHaveLength(1)
    expect(restored.drafts[0].items[1].selected).toBe(true)
    expect(restored.drafts[0].items[1].suggestion.materials).toEqual(['授权书'])
  })

  it('keeps voluntary registration and attendance out of a batch until the event is explicitly selected', () => {
    const base = setup('请于4月8日17点前提交报告。交流会定于4月12日14:30在机房A102举行，本活动自愿报名。')
    const result = base.extractionDrafts[0].result!
    const event = result.events[0]
    // Model a cloud response with an explicit optional registration and an independently known start.
    event.selected = false
    event.inferenceLevel = 'explicit'
    result.standaloneTasks.push({
      tempId: 'registration', parentTempId: null, hierarchyType: 'task', title: '报名交流会',
      actionVerb: '报名', actionObject: '交流会', description: '本活动自愿报名', completionCriteria: [],
      estimatedMinutes: 5, statusSuggestion: 'todo', prioritySuggestion: 'medium', dependencyTempIds: [],
      materialTempIds: [], timePointTempIds: [], evidenceIds: event.evidenceIds, confidence: 0.9,
      inferenceLevel: 'explicit', userConfirmationRequired: true, selected: false,
    })
    const draft = load(base).drafts[0]
    expect(draft.items.find(item => item.suggestion.id === 'registration')?.selected).toBe(false)
    const first = reviewPlanInput(draft, [])
    expect(first.error).toBe('')
    expect(first.selection?.eventTempIds).toEqual([])
    expect(first.selection?.timePointTempIds).not.toContain(event.startTimePointTempId)
    const saved = applyDomainCommitPlan(base, buildReviewPlan(base, draft.id, first.selection!))
    const restored = load(saved)
    expect(restored.tasks.map(task => task.title)).toEqual(['提交报告'])
    expect(saved.events).toHaveLength(0)
    expect(saved.timePoints.some(point => point.type === 'event_start')).toBe(false)
    const pending = restored.drafts[0]
    expect(pending.items.find(item => item.suggestion.id === 'registration')).toMatchObject({ status: '待确认', selected: false })
    const recognition = pending.recognitionResult!
    expect(recognition.events[0].selected).toBe(false)
    restored.drafts[0] = {
      ...pending,
      recognitionResult: { ...recognition, events: recognition.events.map(item => ({ ...item, selected: item.tempId === event.tempId })) },
    }
    const edited = mergeLegacyViewIntoWorkspaceV8(saved, restored)
    const next = reviewPlanInput(load(edited).drafts[0], [])
    expect(next.selection).toMatchObject({ taskTempIds: [], eventTempIds: [event.tempId], timePointTempIds: [event.startTimePointTempId] })
    const confirmed = applyDomainCommitPlan(edited, buildReviewPlan(edited, draft.id, next.selection!))
    expect(confirmed.tasks).toHaveLength(1)
    expect(confirmed.events).toHaveLength(1)
    expect(load(confirmed).events[0].startAt).toMatch(/^2026-04-12T14:30/)
  })

  it('respects standalone grouping without carrying stale stage links into independent time points', () => {
    const base = setup('请于4月8日17点前提交报名表。')
    const result = base.extractionDrafts[0].result!
    const tasks = [...result.standaloneTasks, ...result.milestones.flatMap(item => item.tasks)]
    expect(tasks).toHaveLength(1)
    result.milestones = [{ tempId: 'original', title: '报名', objective: '报名', order: 0, evidenceIds: [], workPackages: [], tasks }]
    result.standaloneTasks = []
    result.projectMatch.decision = 'standalone_task'
    const draft = load(base).drafts[0]
    const selection = reviewPlanInput(draft, []).selection!
    const confirmed = applyDomainCommitPlan(base, buildReviewPlan(base, draft.id, selection))
    expect(confirmed.projects).toEqual([])
    expect(confirmed.timePoints[0].milestoneId).toBeNull()
    expect(confirmed.extractionDrafts[0].result!.milestones).toHaveLength(1)
  })

  it('does not silently create a project for events alone or an undecided match', () => {
    for (const decision of ['new_project', 'uncertain'] as const) {
      const base = setup()
      base.extractionDrafts[0].result!.projectMatch.decision = decision
      let draft = load(base).drafts[0]
      if (decision === 'new_project') draft = setTaskSelection(draft, draft.items[0].id, false)
      const selection = reviewPlanInput(draft, []).selection!
      const confirmed = applyDomainCommitPlan(base, buildReviewPlan(base, draft.id, selection))
      expect(confirmed.events).toHaveLength(1)
      expect(confirmed.projects).toHaveLength(0)
    }
  })

  it('blocks unfinished split placeholders and keeps edited priority on readback', () => {
    const base = setup()
    const view = load(base)
    let draft = view.drafts[0]
    const split = splitReviewItem(draft, draft.items[0].id)
    const placeholder = split.items.find(item => item.suggestion.title.includes('补充步骤'))!
    expect(reviewPlanInput(setTaskSelection(split, placeholder.id, true), []).error).toMatch(/补充步骤/)
    draft = updateReviewItem(draft, draft.items[0].id, { priority: '低' })
    const saved = mergeLegacyViewIntoWorkspaceV8(base, { ...view, drafts: [draft] })
    const plan = buildReviewPlan(saved, draft.id, reviewPlanInput(draft, []).selection!)
    const committed = applyDomainCommitPlan(saved, plan)
    expect(reviewTask(load(committed).tasks[0], committed.tasks[0]).priority).toBe('低')
  })

  it('retains the remaining event after just the last task was confirmed', () => {
    const base = setup(notice.replace('另于 4 月 9 日 12 点前上传', '随表附'))
    const saved = load(base)
    const draft = saved.drafts[0]
    const first = reviewPlanInput(draft, [], draft.items[0].id)
    const seen = applyDomainCommitPlan(base, buildDomainCommitPlan(base, draft.id, first.selection!, now), now)
    const after = load(seen)
    expect(after.events).toHaveLength(0)
    expect(after.drafts[0].status).toBe('部分确认')
    expect(after.tasks[0].materials.map(m => m.name)).toEqual(['报名表'])
    const next = reviewPlanInput(after.drafts[0], after.events)
    expect(next.selection?.eventTempIds).toHaveLength(1)
    const final = load(applyDomainCommitPlan(seen, buildDomainCommitPlan(seen, draft.id, next.selection!, now), now))
    expect(final.drafts[0].status).toBe('已确认')
    expect(final.events[0].startAt).toMatch(/^2026-04-12T14:00/)
  })

  it('keeps reopened items open across a legacy round trip and never reopens committed items', () => {
    const base = setup()
    const view = load(base)
    const item = view.drafts[0].items[0]
    view.drafts[0] = updateDraftItem(view.drafts[0], item.id, {}, '已拒绝')
    const rejected = mergeLegacyViewIntoWorkspaceV8(base, view)
    const next = load(rejected)
    next.drafts[0] = updateDraftItem(next.drafts[0], item.id, {}, '待确认')
    const reopened = mergeLegacyViewIntoWorkspaceV8(rejected, next)
    expect(load(reopened).drafts[0].items[0].status).toBe('待确认')
    reopened.extractionDrafts[0].acceptedEntityTempIds = [item.suggestion.id]
    expect(load(reopened).drafts[0].items[0].status).toBe('已确认')
  })

  it('never counts an unselected task, unchecked event endpoint, or stale time as a save', () => {
    const draft = load(setup()).drafts[0]
    expect(reviewPlanInput(draft, [], draft.items[1].id).error).toMatch(/勾选/)
    draft.recognitionResult!.timePoints.find(point => point.type === 'event_start')!.selected = false
    expect(reviewPlanInput(draft, []).error).toMatch(/活动/)
    expect(reviewPlanInput(draft, [], draft.items[0].id).error).toBe('')
  })
})
