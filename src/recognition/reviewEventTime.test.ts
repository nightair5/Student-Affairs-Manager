import { describe, expect, it } from 'vitest'
import { applyDomainCommitPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import type { WorkspaceV8 } from '../domain/v2/types'
import { parseBusinessDateTime } from '../lib/timeSemantics'
import type { ExtractionDraft, RecognitionFeedbackRecord } from '../types'
import { buildLocalRecognition } from './pipeline'
import { updateReviewItem } from './reviewEdits'
import { previewTentativeTime } from './tentativeTime'
import { updateEventTime } from './reviewEventTime'
import { buildReviewPlan, reviewDraft, reviewPlanInput } from './reviewState'
import { isRecognitionResult } from './schema'
import type { RecognitionResult } from './types'

const now = '2026-03-08T00:00:00.000Z'
const later = '2026-03-09T08:30:00.000Z'
const notice = '请参加答辩，时间另行通知。'
const range = '请于4月8日17点至19点参加答辩。'

function read(workspace: WorkspaceV8) {
  const view = workspaceV8ToLegacyView(workspace)
  return reviewDraft(view.drafts[0], workspace.extractionDrafts[0])
}

function prepare(content = notice, configure?: (result: RecognitionResult) => void) {
  const result = buildLocalRecognition({
    sourceType: 'text', sourceTitle: '手动粘贴消息', content, projects: [],
    referenceTime: new Date(now), timezone: 'Asia/Shanghai',
  })
  configure?.(result)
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
  return { workspace, draft: read(workspace), result, id: result.events[0].tempId }
}

function save(workspace: WorkspaceV8, draft: ExtractionDraft, feedback: RecognitionFeedbackRecord[] = []) {
  const view = workspaceV8ToLegacyView(workspace)
  expect(isRecognitionResult(draft.recognitionResult)).toBe(true)
  return mergeLegacyViewIntoWorkspaceV8(workspace, {
    ...view, drafts: [draft], recognitionFeedback: [...view.recognitionFeedback, ...feedback],
  })
}

function confirm(workspace: WorkspaceV8) {
  const draft = read(workspace)
  const input = reviewPlanInput(draft, workspaceV8ToLegacyView(workspace).events)
  expect(input.error).toBe('')
  const plan = buildReviewPlan(workspace, draft.id, input.selection!)
  const saved = applyDomainCommitPlan(workspace, plan, later)
  expect(applyDomainCommitPlan(saved, plan, later)).toBe(saved)
  return saved
}

function endpoint(draft: ExtractionDraft, kind: 'start' | 'end', index = 0) {
  const result = draft.recognitionResult!
  const event = result.events[index]
  return result.timePoints.find(point => point.tempId === (kind === 'start' ? event.startTimePointTempId : event.endTimePointTempId))
}

describe('manual corrections to a pending event', () => {
  it('resolves a vague start and adds a cross-midnight end without selecting the event or inventing evidence', () => {
    const { workspace, draft, result, id } = prepare()
    const original = structuredClone(draft)
    const checked = structuredClone(draft)
    checked.recognitionResult!.events[0].selected = true
    expect(reviewPlanInput(checked, []).error).toMatch(/活动/)
    const a = updateEventTime(draft, [], id, 'start', '2026-04-08T23:15', now)
    const b = updateEventTime(a.draft, [], id, 'end', '2026-04-09T01:20', later)
    expect(a.error || b.error).toBe('')
    expect(draft).toEqual(original)
    expect(reviewPlanInput(b.draft, []).selection?.eventTempIds).toEqual([])
    expect(b.draft.recognitionResult?.timePoints[0]).toEqual(result.timePoints[0])
    expect(b.draft.recognitionResult?.evidence).toEqual(result.evidence)
    expect(endpoint(b.draft, 'start')).toMatchObject({
      type: 'event_start', rawText: expect.stringContaining('用户'), evidenceIds: [],
      precision: 'exact', isAllDay: false, needsConfirmation: false, selected: true, timezone: 'Asia/Shanghai',
    })
    expect(endpoint(b.draft, 'end')).toMatchObject({ type: 'event_end', evidenceIds: [] })
    const saved = save(workspace, b.draft, [a.feedback!, b.feedback!])
    const restored = read(saved)
    expect(restored.items).toHaveLength(0)
    restored.recognitionResult = structuredClone(restored.recognitionResult!)
    restored.recognitionResult.events[0].selected = true
    const committed = confirm(save(saved, restored))
    const view = workspaceV8ToLegacyView(committed)
    expect(committed.timePoints).toHaveLength(2)
    expect(view.events).toHaveLength(1)
    expect(view.events[0]).toMatchObject({ startAt: '2026-04-08T23:15', endAt: '2026-04-09T01:20', needsConfirmation: false })
    expect(parseBusinessDateTime(view.events[0].startAt!, 'Asia/Shanghai')?.toISOString()).toBe('2026-04-08T15:15:00.000Z')
    expect(view.recognitionFeedback).toEqual([a.feedback, b.feedback])
    expect(a.feedback).toMatchObject({ draftId: draft.id, action: 'modified', createdAt: now })
    expect(a.feedback?.correctedKind).toContain('2026-04-08T23:15')
    expect(JSON.stringify(view.recognitionFeedback)).not.toMatch(/答辩|另行通知/)
    expect(committed.evidenceRefs.every(ref => !ref.quotedText?.includes('2026-04-08'))).toBe(true)
  })

  it('can add and clear missing endpoints, leaving a start-only event valid and an empty start blocked', () => {
    const { workspace, draft, id } = prepare(notice, r => {
      r.timePoints = []
      r.events[0].startTimePointTempId = null
      r.events[0].selected = true
    })
    const start = updateEventTime(draft, [], id, 'start', '2026-04-08T14:00')
    const end = updateEventTime(start.draft, [], id, 'end', '2026-04-08T15:00')
    const clearEnd = updateEventTime(read(save(workspace, end.draft)), [], id, 'end', '')
    expect(clearEnd.error).toBe('')
    expect(clearEnd.draft.recognitionResult?.events[0].endTimePointTempId).toBeNull()
    const committed = confirm(save(workspace, clearEnd.draft))
    expect(committed.events[0].endTimePointId).toBeNull()
    const clearStart = updateEventTime(clearEnd.draft, [], id, 'start', '')
    expect(clearStart.draft.recognitionResult?.timePoints).toEqual([])
    expect(reviewPlanInput(clearStart.draft, []).error).toMatch(/活动/)
  })

  it('can still correct a pending event after all the draft tasks have been confirmed', () => {
    const { workspace, id } = prepare('4月8日17点提交报名表。请于4月9日下午参加答辩。')
    const first = confirm(workspace)
    const draft = read(first)
    expect(draft.items[0].status).toBe('已确认')
    expect(first.events).toHaveLength(0)
    const edit = updateEventTime(draft, [], id, 'start', '2026-04-09T15:00', now)
    expect(edit.error).toBe('')
    expect(edit.draft.recognitionResult?.events[0].selected).toBe(false)
    edit.draft.recognitionResult!.events[0].selected = true
    const saved = save(first, edit.draft, [edit.feedback!])
    const final = confirm(saved)
    expect(final.tasks).toEqual(saved.tasks)
    expect(final.materials).toEqual(saved.materials)
    expect(final.timePoints.slice(0, saved.timePoints.length)).toEqual(saved.timePoints)
    expect(workspaceV8ToLegacyView(final).events[0].startAt).toBe('2026-04-09T15:00')
  })

  it('restores a vague source exactly after a reload and ignores repeated inputs', () => {
    const { workspace, draft, result, id } = prepare()
    const edit = updateEventTime(draft, [], id, 'start', '2026-04-08T14:00')
    const same = updateEventTime(edit.draft, [], id, 'start', '2026-04-08T14:00')
    expect(same.draft).toBe(edit.draft)
    expect(same.feedback).toBeUndefined()
    const restored = read(save(workspace, edit.draft))
    const clear = updateEventTime(restored, [], id, 'start', '')
    expect(clear.draft.recognitionResult).toEqual(result)
    expect(updateEventTime(clear.draft, [], id, 'start', '').feedback).toBeUndefined()
  })

  it('keeps a date-only quote instead of inventing midnight or rewriting a source date on correction', () => {
    const { draft, result, id } = prepare('4月8日参加答辩。')
    const source = result.timePoints[0]
    expect(source.precision).toBe('date_only')
    const edit = updateEventTime(draft, [], id, 'start', '2026-04-08T11:00')
    expect(endpoint(edit.draft, 'start')).toMatchObject({ normalizedValue: '2026-04-08T11:00', evidenceIds: [] })
    const clear = updateEventTime(edit.draft, [], id, 'start', '')
    expect(endpoint(clear.draft, 'start')).toMatchObject({ rawText: source.rawText, normalizedValue: null, needsConfirmation: true })
    expect(clear.draft.recognitionResult?.timePoints[0]).toEqual(source)
    expect(reviewPlanInput(clear.draft, []).error).toMatch(/活动/)
  })

  it('keeps the original endpoint intact and returns to a pending source quote on clearing', () => {
    const { workspace, draft, result, id } = prepare(range)
    const changed = updateEventTime(draft, [], id, 'end', '2026-04-08T20:00', now)
    const edit = updateEventTime(changed.draft, [], id, 'end', '2026-04-08T21:00', later)
    expect(edit.draft.recognitionResult?.timePoints).toHaveLength(3)
    expect(edit.feedback?.originalKind).toContain('2026-04-08T20:00')
    const clear = updateEventTime(read(save(workspace, edit.draft)), [], id, 'end', '', later)
    expect(clear.error).toBe('')
    expect(clear.draft.recognitionResult?.timePoints.slice(0, 2)).toEqual(result.timePoints)
    expect(endpoint(clear.draft, 'end')).toMatchObject({
      rawText: result.timePoints[1].rawText, evidenceIds: result.timePoints[1].evidenceIds,
      normalizedValue: null, needsConfirmation: true, selected: false,
    })
    expect(reviewPlanInput(clear.draft, []).error).toMatch(/活动/)
    const retry = updateEventTime(clear.draft, [], id, 'end', '2026-04-08T18:45')
    expect(workspaceV8ToLegacyView(confirm(save(workspace, retry.draft))).events[0].endAt).toBe('2026-04-08T18:45')
  })

  it('protects accepted events and isolates an endpoint still shared with a pending event', () => {
    const { workspace, result, id } = prepare(range, r => {
      r.events.push({ ...r.events[0], tempId: 'second', title: '旁听展示', selected: false })
    })
    const first = confirm(workspace)
    const original = structuredClone(first)
    const events = workspaceV8ToLegacyView(first).events
    const pending = read(first)
    const denied = updateEventTime(pending, events, id, 'start', '2026-04-08T09:00')
    expect(denied.error).toBeTruthy()
    expect(denied.draft).toBe(pending)
    expect(denied.feedback).toBeUndefined()
    const changed = updateEventTime(pending, events, 'second', 'start', '2026-04-08T18:00')
    expect(changed.error).toBe('')
    expect(endpoint(changed.draft, 'start', 0)).toEqual(result.timePoints[0])
    expect(endpoint(changed.draft, 'start', 1)?.normalizedValue).toBe('2026-04-08T18:00')
    changed.draft.recognitionResult!.events[1].selected = true
    const final = confirm(save(first, changed.draft))
    expect(first).toEqual(original)
    expect(final.events[0]).toEqual(original.events[0])
    expect(final.timePoints.slice(0, 2)).toEqual(original.timePoints)
    expect(workspaceV8ToLegacyView(final).events.map(event => event.startAt)).toEqual([result.timePoints[0].normalizedValue, '2026-04-08T18:00'])
  })

  it('defers reversed ranges to the standard review gate and accepts a subsequent end correction', () => {
    const { draft, id } = prepare(range)
    const moved = updateEventTime(draft, [], id, 'start', '2026-04-08T20:00')
    expect(moved.error).toBe('')
    expect(reviewPlanInput(moved.draft, []).error).toMatch(/活动/)
    const fixed = updateEventTime(moved.draft, [], id, 'end', '2026-04-08T21:00')
    expect(reviewPlanInput(fixed.draft, []).selection?.eventTempIds).toEqual([id])
  })

  it.each(['2026-02-29T10:00', '2026-04-09T25:00', '2026-04-08', '1970-01-01T00:00', '2026-04-09T14:00Z'])(
    'rejects invalid local input %s without replacing a valid endpoint', value => {
      const { draft, id } = prepare(range)
      const change = updateEventTime(draft, [], id, 'start', value)
      expect(change.draft).toBe(draft)
      expect(change.error).toBeTruthy()
      expect(change.feedback).toBeUndefined()
    },
  )

  it('does not silently alter archived drafts, nonexistent events or a full time-point list', () => {
    const { draft, id } = prepare(range, r => {
      while (r.timePoints.length < 60) r.timePoints.push({ ...r.timePoints[0], tempId: 'taken-' + r.timePoints.length })
    })
    const archived = { ...draft, workflowStatus: 'archived' as const }
    expect(updateEventTime(archived, [], id, 'start', '2026-04-08T12:00').draft).toBe(archived)
    expect(updateEventTime(draft, [], 'missing', 'start', '2026-04-08T12:00').error).toBeTruthy()
    const full = updateEventTime(draft, [], id, 'start', '2026-04-08T12:00')
    expect(full.draft).toBe(draft)
    expect(full.error).toBeTruthy()
  })

  it('rejects duplicate endpoint IDs and nonexistent local clock times', () => {
    const { draft, result, id } = prepare(range, r => { r.timePoints[0].timezone = 'America/New_York' })
    const gap = updateEventTime(draft, [], id, 'start', '2026-03-08T02:15')
    expect(gap.error).toBeTruthy()
    expect(gap.draft).toBe(draft)
    result.timePoints.push({ ...result.timePoints[0] })
    const duplicate = updateEventTime(draft, [], id, 'start', '2026-04-08T14:30')
    expect(duplicate.error).toBeTruthy()
    expect(duplicate.draft).toBe(draft)
  })
})

describe('explicit adoption of tentative times', () => {
  const text = '拟于5月11日17点前提交申请表。答辩暂定于5月12日14点举行，具体时间另行通知。'
  it('requires an event decision after adoption and restores the original question on clear', () => {
    const { workspace, draft, id } = prepare(text)
    const source = endpoint(draft, 'start')!
    const preview = previewTentativeTime(draft, text, source.tempId)
    if (preview?.kind !== 'event') throw new Error('缺少暂定活动依据')
    expect(preview.eventId).toBe(id)
    const edit = updateEventTime(draft, [], id, preview.endpoint, preview.value, later)
    expect(edit.error).toBe('')
    const saved = save(workspace, edit.draft, [edit.feedback!])
    const reopened = read(saved)
    expect(reopened.recognitionResult?.events[0].selected).toBe(false)
    expect(saved.events).toHaveLength(0)
    expect(endpoint(reopened, 'start')).toMatchObject({ normalizedValue: '2026-05-12T14:00', needsConfirmation: false })
    expect(previewTentativeTime(reopened, text, endpoint(reopened, 'start')!.tempId)).toBeUndefined()
    const cleared = updateEventTime(reopened, [], id, 'start', '', later)
    expect(endpoint(cleared.draft, 'start')).toEqual(source)
    expect(previewTentativeTime(read(save(saved, cleared.draft)), text, source.tempId)).toEqual(preview)
  })

  it('persists each verified time only once through review, reload and explicit commit', () => {
    const { workspace, draft, id } = prepare(text)
    const source = draft.recognitionResult!.timePoints.find(point => point.relatedTaskTempIds.length)!
    const task = previewTentativeTime(draft, text, source.tempId)
    const event = previewTentativeTime(draft, text, endpoint(draft, 'start')!.tempId)
    if (task?.kind !== 'task' || event?.kind !== 'event') throw new Error('缺少暂定时间依据')
    const edited = updateReviewItem(draft, task.itemId, { deadline: task.value }, undefined, later)
    expect(previewTentativeTime(edited, text, source.tempId)).toBeUndefined()
    const changed = updateEventTime(edited, [], id, event.endpoint, event.value, later)
    const saved = save(workspace, changed.draft, [changed.feedback!])
    const reopened = read(saved)
    expect(reopened.items[0].suggestion.deadline).toBe(task.value)
    expect(saved.tasks).toHaveLength(0)
    reopened.recognitionResult = structuredClone(reopened.recognitionResult!)
    reopened.recognitionResult.events[0].selected = true
    reopened.items[0].selected = true
    const committed = confirm(save(saved, reopened))
    const view = workspaceV8ToLegacyView(committed)
    expect(view.events).toMatchObject([{ startAt: '2026-05-12T14:00', needsConfirmation: false }])
    expect(view.tasks).toMatchObject([{ deadline: '2026-05-11T17:00' }])
    expect(committed.timePoints).toHaveLength(2)
    expect(committed.sourceVersions[0].rawText).toBe(text)
  })
})
