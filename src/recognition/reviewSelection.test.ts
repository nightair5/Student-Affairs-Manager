import { describe, expect, it, vi } from 'vitest'
import { buildDomainCommitPlan, commitDomainPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import type { WorkspaceV8 } from '../domain/v2/types'
import type { RecognitionResult, TaskSuggestionV2, TimePointSuggestionV2 } from './types'
import { reviewSelection } from './reviewSelection'

const now = '2026-03-08T00:00:00.000Z'
const text = '4月8日17点前提交报名表，使用校外数据的同学另于4月9日12点前上传授权书。答辩由4月10日改至4月12日14点至16点。'

function task(tempId: string, title: string, selected: boolean): TaskSuggestionV2 {
  return {
    tempId, title, actionVerb: title.slice(0, 2), actionObject: title.slice(2), description: title,
    parentTempId: null, hierarchyType: 'task', completionCriteria: [], estimatedMinutes: null,
    statusSuggestion: 'todo', prioritySuggestion: 'medium', dependencyTempIds: [], materialTempIds: [],
    timePointTempIds: [`due-${tempId}`], evidenceIds: ['source'], confidence: 0.9,
    inferenceLevel: selected ? 'explicit' : 'optional_suggestion', userConfirmationRequired: true, selected,
  }
}

function point(tempId: string, type: TimePointSuggestionV2['type'], rawText: string, date: string, taskId?: string): TimePointSuggestionV2 {
  return {
    tempId, type, rawText, normalizedValue: `2026-04-${date}:00+08:00`, timezone: 'Asia/Shanghai',
    isAllDay: false, precision: 'exact', needsConfirmation: false, relatedTaskTempIds: taskId ? [taskId] : [],
    relatedMaterialTempIds: [], evidenceIds: ['source'], confidence: 0.95, selected: true,
  }
}

function fixture(): RecognitionResult {
  return {
    schemaVersion: '2.0', promptVersion: 'fixture', modelName: 'local-rules', createdAt: now,
    sourceSummary: { title: '匿名通知', sourceType: 'text', notificationType: 'project_correction', summary: text, requiresAction: true, actionReason: '报名' },
    projectMatch: { decision: 'standalone_task', matchedProjectId: null, suggestedProjectTitle: null, confidence: 0.9, reasons: [] },
    projectSuggestion: null, milestones: [], standaloneTasks: [task('form', '提交报名表', true), task('consent', '上传授权书', false)],
    materials: [],
    timePoints: [
      point('due-form', 'registration_deadline', '4月8日17点前', '08T17:00', 'form'),
      point('due-consent', 'submission_deadline', '4月9日12点前', '09T12:00', 'consent'),
      point('start', 'event_start', '4月12日14点', '12T14:00'),
      point('end', 'event_end', '16点', '12T16:00'),
    ],
    events: [{
      tempId: 'defence', title: '答辩', description: '答辩改期', startTimePointTempId: 'start', endTimePointTempId: 'end',
      location: null, evidenceIds: ['source'], confidence: 0.9, inferenceLevel: 'explicit', selected: true,
    }],
    evidence: [{ id: 'source', sourceId: 'notice', field: 'description', quote: text }],
    conflicts: [], ambiguities: [], ignoredContent: [],
    quality: {
      overallConfidence: 0.9, hierarchyConfidence: 1, dateConfidence: 1, evidenceCoverage: 1, duplicateRisk: 0,
      overFragmentationRisk: 0, missingActionRisk: 0, needsHumanReview: true, reviewReasons: [],
    },
  }
}

function pending(result = fixture()) {
  const base = createGoldenWorkspaceV8()
  const workspace: WorkspaceV8 = {
    ...base,
    sources: base.sources.map((source) => ({ ...source, status: 'needs_review' })),
    sourceVersions: base.sourceVersions.map((source) => ({ ...source, rawText: text })),
    extractionDrafts: [{
      id: 'review', recognitionRunId: base.recognitionRuns[0].id, status: 'needs_review', result,
      acceptedEntityTempIds: [], rejectedEntityTempIds: [], commitOperationIds: [], createdAt: now, updatedAt: now,
    }],
    projects: [], milestones: [], workPackages: [], tasks: [], materials: [], timePoints: [],
    events: [], evidenceRefs: [], historyRecords: [], reminderRecords: [],
  }
  const { items } = workspaceV8ToLegacyView(workspace).drafts[0]
  for (const item of items) item.selected = item.suggestion.id === 'form'
  return { workspace, items, result }
}

describe('review selections before a v8 domain commit', () => {
  it('keeps an independent rescheduled event and leaves unticked actions pending through retries and reload', async () => {
    const { workspace, result, items } = pending()
    const store = new MemoryWorkspaceRecordStore()
    const repository = new CanonicalWorkspaceRepository(store)
    await repository.save(workspace)
    const plan = buildDomainCommitPlan(workspace, 'review', reviewSelection(result, items), now)
    vi.spyOn(store, 'transaction').mockRejectedValueOnce(new Error('simulated write failure'))
    await expect(commitDomainPlan(repository, plan, now)).rejects.toThrow('simulated write failure')
    expect(await repository.load()).toMatchObject({ tasks: [], events: [], timePoints: [] })
    await commitDomainPlan(repository, plan, now)
    await commitDomainPlan(repository, plan, now)
    const saved = (await new CanonicalWorkspaceRepository(store).load())!
    expect(saved.events).toHaveLength(1)
    expect(saved.tasks).toHaveLength(1)
    expect(saved.tasks[0].estimatedMinutes).toBeNull()
    expect(saved.timePoints.map((entry) => entry.rawText)).toEqual(['4月8日17点前', '4月12日14点', '16点'])
    expect(saved.extractionDrafts[0].commitOperationIds).toEqual([plan.operationId])
    const view = workspaceV8ToLegacyView(saved)
    expect(view.events[0]).toMatchObject({ title: '答辩', startAt: '2026-04-12T14:00:00+08:00', endAt: '2026-04-12T16:00:00+08:00' })
    expect(view.drafts[0].items.map((item) => item.status)).toEqual(['已确认', '待确认'])
    expect(items[0].suggestion.estimatedMinutes).toBe(30)
    expect(view.tasks[0].estimatedMinutes).toBe(items[0].suggestion.estimatedMinutes)
    view.tasks[0].title = '提交新版报名表'
    expect(mergeLegacyViewIntoWorkspaceV8(saved, view).tasks[0].estimatedMinutes).toBeNull()
    view.tasks[0].estimatedMinutes = 45
    expect(mergeLegacyViewIntoWorkspaceV8(saved, view).tasks[0].estimatedMinutes).toBe(45)
  })

  it.each([30, 45, 120])('retains an explicit %i minute estimate through review and an unrelated edit', minutes => {
    const original = fixture()
    original.standaloneTasks[0].estimatedMinutes = minutes
    const { workspace, result, items } = pending(original)
    expect(items[0].suggestion.estimatedMinutes).toBe(minutes)
    const plan = buildDomainCommitPlan(workspace, 'review', reviewSelection(result, items), now)
    expect(plan.create.tasks[0].estimatedMinutes).toBe(minutes)
    const saved = { ...workspace, tasks: plan.create.tasks }
    const view = workspaceV8ToLegacyView(saved)
    view.tasks[0].title = '另存的任务名'
    expect(mergeLegacyViewIntoWorkspaceV8(saved, view).tasks[0].estimatedMinutes).toBe(minutes)
  })

  it('supports an event-only notice with an explicit start and no stated end', () => {
    const result = fixture()
    result.standaloneTasks = []
    result.events[0].endTimePointTempId = null
    result.timePoints = result.timePoints.filter((entry) => entry.tempId === 'start')
    const { workspace } = pending(result)
    const plan = buildDomainCommitPlan(workspace, 'review', reviewSelection(result, []), now)
    expect(plan.create).toMatchObject({ tasks: [], projects: [], events: [{ title: '答辩', endTimePointId: null }] })
  })

  it('keeps only explicit rejections and changed fields, without including an independent event on single confirmation', () => {
    const { result, items } = pending()
    items[1].status = '已拒绝'
    items[0].suggestion.title = '提交最终报名表'
    items[0].suggestion.deadline = '2026-04-08T14:30'
    expect(reviewSelection(result, items, 'single')).toEqual({
      taskTempIds: ['form'], materialTempIds: [], timePointTempIds: ['due-form'], eventTempIds: [],
      rejectedTempIds: ['consent'], taskOverrides: { form: { title: '提交最终报名表', deadline: '2026-04-08T14:30' } },
    })
  })

  it('does not pull an unreferenced superseded deadline into the new task through a stale reverse link', () => {
    const { result, items } = pending()
    result.timePoints.unshift(point('old', 'task_deadline', '原定4月7日', '07T15:00', 'form'))
    result.timePoints.push(point('plan', 'planned_start', '建议提前一天', '07T17:00', 'form'))
    const selection = reviewSelection(result, items)
    expect(selection.timePointTempIds).not.toContain('old')
    expect(selection.timePointTempIds).toEqual(expect.arrayContaining(['due-form', 'plan']))
    expect(selection.taskOverrides?.form?.deadline).toBeUndefined()
  })

  it('respects a user correction even if it matches an unrelated reverse-only date', () => {
    const { workspace, result, items } = pending()
    const earlier = point('old', 'task_deadline', '原定4月7日', '07T15:00', 'form')
    result.timePoints.unshift(earlier)
    items[0].suggestion.deadline = earlier.normalizedValue!
    const plan = buildDomainCommitPlan(workspace, 'review', reviewSelection(result, items), now)
    expect(plan.create.timePoints.find((entry) => entry.type === 'registration_deadline')?.normalizedValue)
      .toBe(earlier.normalizedValue)
  })

  it('distinguishes omitted selection state from a deliberate opt-in to a conditional action', () => {
    const { result, items } = pending()
    result.materials.push({
      tempId: 'attachment', name: '授权书', required: true, formatRequirements: [], namingRequirements: [],
      quantity: null, submissionChannel: null, relatedTaskTempIds: ['consent'], evidenceIds: ['source'], confidence: 0.9, selected: true,
    })
    result.standaloneTasks[1].materialTempIds.push('attachment')
    delete items[1].selected
    expect(reviewSelection(result, items)).toMatchObject({ taskTempIds: ['form'], materialTempIds: [], rejectedTempIds: [] })
    items[1].selected = true
    expect(reviewSelection(result, items)).toMatchObject({ taskTempIds: ['form', 'consent'], materialTempIds: ['attachment'] })
  })

  it('includes an event when the single selected task references its start in both directions', () => {
    const { result, items } = pending()
    result.timePoints[2].relatedTaskTempIds.push('form')
    expect(reviewSelection(result, [items[0]], 'single').eventTempIds).toEqual([])
    result.standaloneTasks[0].timePointTempIds.push('start')
    expect(reviewSelection(result, [items[0]], 'single')).toMatchObject({
      timePointTempIds: ['due-form', 'start', 'end'], eventTempIds: ['defence'],
    })
  })

  it('rejects a backwards range but preserves an explicit overnight event', () => {
    const { result, items } = pending()
    result.timePoints[3].normalizedValue = '2026-04-12T01:00:00+08:00'
    expect(reviewSelection(result, items).eventTempIds).toEqual([])
    result.timePoints[3].normalizedValue = '2026-04-13T01:00:00+08:00'
    expect(reviewSelection(result, items).eventTempIds).toEqual(['defence'])
  })

  it.each(['unticked', 'missing', 'wrong role', 'undated', 'unselected end'])('excludes the entire event if %s, even with reverse links to a task', (scenario) => {
    const { result, items } = pending()
    const event = result.events[0]
    const end = result.timePoints[3]
    result.timePoints[2].relatedTaskTempIds.push('form')
    if (scenario === 'unticked') event.selected = false
    if (scenario === 'missing') event.endTimePointTempId = 'missing'
    if (scenario === 'wrong role') event.endTimePointTempId = 'due-consent'
    if (scenario === 'undated') end.normalizedValue = null
    if (scenario === 'unselected end') end.selected = false
    expect(reviewSelection(result, items)).toMatchObject({ timePointTempIds: ['due-form'], eventTempIds: [] })
  })
})
