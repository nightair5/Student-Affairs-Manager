import { describe, expect, it } from 'vitest'
import { commitDomainPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import type { WorkspaceV8 } from '../domain/v2/types'
import { parseBusinessDateTime } from '../lib/timeSemantics'
import type { ExtractionDraft, RecognitionFeedbackRecord } from '../types'
import { buildLocalRecognition } from './pipeline'
import { applyReplyDeadline } from './replyDeadline'
import { updateReviewItem } from './reviewEdits'
import { reviewTaskTimePoints, tasksOf } from './reviewSelection'
import { buildReviewPlan, reviewDraft, reviewPlanInput, setTaskSelection } from './reviewState'
import { isRecognitionResult } from './schema'

const created = '2026-03-01T00:00:00.000Z'
const edited = '2027-01-01T00:00:00.000Z'
const confirmed = '2027-01-01T00:01:00.000Z'
const release = '2026-12-31T23:40'
const notice = '结果发布日期目前未知；若入选，须在发布后48小时内回复参加意向。'

function read(workspace: WorkspaceV8) {
  const view = workspaceV8ToLegacyView(workspace)
  return reviewDraft(view.drafts[0], workspace.extractionDrafts[0], view.recognitionFeedback, view.events)
}

function prepare(content = notice, timezone = 'Asia/Shanghai') {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名入选通知', referenceTime: new Date(created), timezone, projects: [],
  })
  const base = createGoldenWorkspaceV8()
  const workspace: WorkspaceV8 = {
    ...base, settings: { ...base.settings, defaultTimezone: timezone },
    sources: base.sources.map(source => ({ ...source, status: 'needs_review' })),
    sourceVersions: base.sourceVersions.map(version => ({ ...version, rawText: content })),
    recognitionRuns: base.recognitionRuns.map(run => ({ ...run, provider: 'local-rules', modelName: result.modelName })),
    extractionDrafts: [{
      id: 'reply-review', recognitionRunId: base.recognitionRuns[0].id, status: 'needs_review', result,
      acceptedEntityTempIds: [], rejectedEntityTempIds: [], commitOperationIds: [], createdAt: created, updatedAt: created,
    }],
    projects: [], milestones: [], workPackages: [], tasks: [], materials: [], timePoints: [],
    events: [], evidenceRefs: [], historyRecords: [], reminderRecords: [],
  }
  const draft = read(workspace)
  const reply = tasksOf(result).find(task => task.actionVerb === '回复')!
  const item = draft.items.find(candidate => candidate.suggestion.id === reply.tempId)!
  const points = reviewTaskTimePoints(result, reply.tempId)
  const announcement = points.find(point => point.type === 'result_announcement')!
  const deadline = points.find(point => point.type === 'task_deadline')!
  expect(announcement).toMatchObject({ normalizedValue: null, precision: 'vague', selected: false })
  expect(deadline).toMatchObject({ normalizedValue: null, precision: 'relative', selected: false })
  return { workspace, draft, reply, item, announcement, deadline }
}

function save(workspace: WorkspaceV8, draft: ExtractionDraft, feedback?: RecognitionFeedbackRecord) {
  const view = workspaceV8ToLegacyView(workspace)
  expect(isRecognitionResult(draft.recognitionResult)).toBe(true)
  return mergeLegacyViewIntoWorkspaceV8(workspace, {
    ...view, drafts: [draft], recognitionFeedback: feedback ? [...view.recognitionFeedback, feedback] : view.recognitionFeedback,
  })
}

function blocked(draft: ExtractionDraft, id: string, value = release) {
  const before = structuredClone(draft)
  const attempt = applyReplyDeadline(draft, id, value, edited)
  expect(attempt.error.trim()).not.toBe('')
  expect(attempt.feedback).toBeUndefined()
  expect(attempt.draft).toEqual(before)
  expect(draft).toEqual(before)
}

describe('user adoption of a result-relative reply deadline', () => {
  it('saves and reloads a pending choice, then commits only the reply deadline across New Year', async () => {
    const { workspace, draft, reply, item, announcement, deadline } = prepare(notice + '\n请于12月30日15:00提交报名表。')
    const before = structuredClone(draft)
    expect(draft.items).toHaveLength(2)
    expect(item.selected).toBe(false)
    const other = draft.items.find(entry => entry.id !== item.id)!
    const store = new MemoryWorkspaceRecordStore()
    const repo = new CanonicalWorkspaceRepository(store)
    await repo.save(workspace)
    const change = applyReplyDeadline(draft, item.id, release, edited)
    expect(change.error).toBe('')
    expect(change.feedback).toMatchObject({ draftId: draft.id, action: 'modified', createdAt: edited })
    expect(draft).toEqual(before)
    expect(change.draft.items.find(entry => entry.id === other.id)).toEqual(other)
    expect(change.draft.recognitionResult?.evidence).toEqual(before.recognitionResult?.evidence)
    await repo.save(save(workspace, change.draft, change.feedback))

    const reopened = new CanonicalWorkspaceRepository(store)
    const pending = (await reopened.load())!
    expect(pending).toMatchObject({ tasks: [], timePoints: [], events: [] })
    const restored = read(pending)
    const updated = restored.items.find(entry => entry.id === item.id)!
    expect(updated).toMatchObject({ status: '待确认', selected: false })
    expect(updated.history).toEqual(expect.arrayContaining([expect.objectContaining({ actor: 'user', changedAt: edited })]))
    expect(restored.items.find(entry => entry.id === other.id)).toEqual(other)
    expect(reviewTaskTimePoints(restored.recognitionResult!, other.suggestion.id))
      .toEqual(reviewTaskTimePoints(before.recognitionResult!, other.suggestion.id))
    const points = reviewTaskTimePoints(restored.recognitionResult!, reply.tempId)
    expect(points).toHaveLength(2)
    expect(points.find(point => point.type === 'result_announcement')).toMatchObject({
      tempId: announcement.tempId, rawText: announcement.rawText, evidenceIds: announcement.evidenceIds,
      normalizedValue: release, precision: 'exact', selected: false, needsConfirmation: false,
    })
    const due = points.find(point => point.type === 'task_deadline')!
    expect(due).toMatchObject({
      tempId: deadline.tempId, rawText: deadline.rawText, evidenceIds: deadline.evidenceIds,
      selected: true, needsConfirmation: false, precision: 'exact', timezone: 'Asia/Shanghai',
    })
    expect(parseBusinessDateTime(due.normalizedValue!, due.timezone)?.toISOString()).toBe('2027-01-02T15:40:00.000Z')
    expect(updated.suggestion.deadline).toBe(due.normalizedValue)
    expect(reviewPlanInput(restored, []).selection?.timePointTempIds).not.toContain(due.tempId)
    blocked(restored, item.id, '2027-01-02T18:00')
    const selected = setTaskSelection(restored, item.id, true, confirmed)
    const ready = save(pending, selected)
    await reopened.save(ready)
    const input = reviewPlanInput(read(ready), [], item.id)
    expect(input.error).toBe('')
    expect(input.selection).toMatchObject({ taskTempIds: [reply.tempId], timePointTempIds: [due.tempId], eventTempIds: [] })
    const plan = buildReviewPlan(ready, draft.id, input.selection!)
    await commitDomainPlan(reopened, plan, confirmed)
    await commitDomainPlan(reopened, plan, confirmed)
    const final = (await new CanonicalWorkspaceRepository(store).load())!
    expect(final.tasks).toHaveLength(1)
    expect(final.timePoints).toMatchObject([{
      type: 'task_deadline', taskId: final.tasks[0].id, rawText: deadline.rawText,
      normalizedValue: due.normalizedValue, legacyData: { evidenceIds: deadline.evidenceIds },
    }])
    expect(final.extractionDrafts[0].acceptedEntityTempIds).not.toContain(announcement.tempId)
    expect(final.extractionDrafts[0].commitOperationIds).toEqual([plan.operationId])
    expect(final.evidenceRefs.some(ref => ref.quotedText?.includes(announcement.rawText))).toBe(true)
    expect(final.evidenceRefs.some(ref => ref.quotedText?.includes(deadline.rawText))).toBe(true)
    expect(final.evidenceRefs.every(ref => !ref.quotedText?.includes(release))).toBe(true)
    expect(workspaceV8ToLegacyView(final).recognitionFeedback).toContainEqual(change.feedback)
    expect(read(final).items.find(entry => entry.id === other.id)?.status).toBe('待确认')
    blocked(read(final), item.id)
  })

  it('counts elapsed hours through the spring transition in the declared timezone', () => {
    const { draft, item } = prepare(notice.replace('48小时', '24小时'), 'America/New_York')
    const change = applyReplyDeadline(draft, item.id, '2026-03-07T10:15', edited)
    expect(change.error).toBe('')
    const due = change.draft.items.find(entry => entry.id === item.id)!.suggestion.deadline
    expect(parseBusinessDateTime(due, 'America/New_York')?.toISOString()).toBe('2026-03-08T15:15:00.000Z')
  })

  it('keeps a previously hand-edited deadline and its history intact after a reload', () => {
    const { workspace, draft, item } = prepare()
    const custom = updateReviewItem(draft, item.id, { deadline: '2027-01-03T09:30' }, undefined, created)
    const saved = read(save(workspace, custom))
    expect(saved.items[0].suggestion.deadline).toBe('2027-01-03T09:30')
    blocked(saved, item.id)
  })

  it('rejects a declined item, a non-local result, and deadlines given in days', () => {
    const { draft, item } = prepare()
    blocked(updateReviewItem(draft, item.id, {}, '已拒绝', created), item.id)
    const accepted = structuredClone(draft)
    accepted.items[0].status = '已确认'
    blocked(accepted, item.id)
    blocked({ ...draft, workflowStatus: 'archived' }, item.id)
    const remote = structuredClone(draft)
    remote.modelName = 'remote-test'
    remote.recognitionResult!.modelName = 'remote-test'
    blocked(remote, item.id)
    const days = prepare(notice.replace('48小时', '2天'))
    blocked(days.draft, days.item.id)
  })

  it('requires a single linked announcement and a single relative deadline', () => {
    for (const kind of ['result_announcement', 'task_deadline']) {
      const { draft, item, reply } = prepare()
      const result = draft.recognitionResult!
      const extra = structuredClone(result.timePoints.find(point => point.type === kind)!)
      extra.tempId += '-other'
      result.timePoints.push(extra)
      tasksOf(result).find(task => task.tempId === reply.tempId)!.timePointTempIds.push(extra.tempId)
      blocked(draft, item.id)
    }
  })

  it('does not use swapped precision or an already selected release as a pending clock', () => {
    const { draft, item } = prepare()
    const invalid = structuredClone(draft)
    invalid.recognitionResult!.timePoints.find(t => t.type === 'result_announcement')!.precision = 'relative'
    invalid.recognitionResult!.timePoints.find(t => t.type === 'task_deadline')!.precision = 'vague'
    blocked(invalid, item.id)
    draft.recognitionResult!.timePoints.find(t => t.type === 'result_announcement')!.selected = true
    blocked(draft, item.id)
  })

  it('requires evidence for both the unknown publication time and the quoted duration', () => {
    for (const kind of ['result_announcement', 'task_deadline']) {
      const { draft, item } = prepare()
      const point = draft.recognitionResult!.timePoints.find(entry => entry.type === kind)!
      point.evidenceIds = []
      blocked(draft, item.id)
    }
    const { draft, item } = prepare()
    draft.recognitionResult!.timePoints.find(t => t.type === 'task_deadline')!.rawText = '发布后72小时内'
    blocked(draft, item.id)
  })

  it.each(['结果发布日期已确定', '结果发布时间请查公告', '地点另行通知'])('requires publication evidence explicitly saying the time is unknown in %s', quote => {
    const { draft } = prepare()
    const result = draft.recognitionResult!
    const point = result.timePoints.find(entry => entry.type === 'result_announcement')!
    const evidence = result.evidence.find(entry => point.evidenceIds.includes(entry.id))!
    result.sourceSummary.summary = result.sourceSummary.summary.replace(point.rawText, quote)
    point.rawText = quote
    evidence.quote = quote
    evidence.quotedText = quote
    blocked(draft, draft.items[0].id)
  })

  it('rejects a nonexistent or ambiguous local clock, including an ambiguous computed deadline', () => {
    const { draft, item } = prepare(notice, 'America/New_York')
    blocked(draft, item.id, '2026-03-08T02:30')
    blocked(draft, item.id, '2026-11-01T01:30')
    blocked(draft, item.id, '2026-10-30T01:30')
  })

  it.each(['', '2026-02-29T10:00', '2026-12-31', '2026-12-31T24:61'])('does not adopt invalid input %s', value => {
    const { draft, item } = prepare()
    blocked(draft, item.id, value)
  })
})
