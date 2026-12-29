import { describe, expect, it } from 'vitest'
import { applyDomainCommitPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import type { WorkspaceV8 } from '../domain/v2/types'
import { buildLocalRecognition } from './pipeline'
import { buildReviewPlan, ignoredEvents, pendingEvents, reviewDraft, reviewPlanInput, setEventDisposition } from './reviewState'

const now = '2026-03-08T00:00:00.000Z'
const notice = '请参加答辩，时间另行通知。'

function prepare(content = notice): WorkspaceV8 {
  const result = buildLocalRecognition({
    sourceType: 'text', sourceTitle: '手动粘贴消息', content, projects: [],
    referenceTime: new Date(now), timezone: 'Asia/Shanghai',
  })
  const base = createGoldenWorkspaceV8()
  return {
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
}

function read(workspace: WorkspaceV8) {
  const view = workspaceV8ToLegacyView(workspace)
  const { events, recognitionFeedback: feedback } = view
  const draft = reviewDraft(view.drafts[0], workspace.extractionDrafts[0], feedback, events)
  const pending = pendingEvents(draft, events, feedback)
  const ignored = ignoredEvents(draft, events, feedback)
  const input = reviewPlanInput(draft, events, undefined, feedback)
  return { view, events, feedback, draft, pending, ignored, input }
}

function decide(workspace: WorkspaceV8, id: string, decision: 'ignored' | 'restored') {
  const { view, draft, events, feedback } = read(workspace)
  const result = setEventDisposition(draft, events, feedback, id, decision, now)
  expect(result.error).toBe('')
  expect(result.draft.recognitionResult?.events.find(event => event.tempId === id)?.selected).toBe(false)
  expect(result.feedback).toMatchObject({ draftId: draft.id, originalKind: 'event:' + id, correctedKind: decision })
  expect(JSON.stringify(result.feedback)).not.toMatch(/答辩|时间另行通知/)
  return mergeLegacyViewIntoWorkspaceV8(workspace, {
    ...view, drafts: [result.draft], recognitionFeedback: [...feedback, result.feedback!],
  })
}

function commit(workspace: WorkspaceV8) {
  const { draft, input } = read(workspace)
  expect(input.error).toBe('')
  const plan = buildReviewPlan(workspace, draft.id, input.selection!)
  const saved = applyDomainCommitPlan(workspace, plan, now)
  expect(applyDomainCommitPlan(saved, plan, now)).toBe(saved)
  return saved
}

describe('explicit decisions about unconfirmed events', () => {
  it('distinguishes a deferred unchecked event from an ignored one and restores it unchecked after reload', () => {
    const input = prepare()
    const original = structuredClone(input)
    const { pending } = read(input)
    expect(pending).toMatchObject([{ selected: false }])
    const id = pending[0].tempId
    const saved = decide(input, id, 'ignored')
    const after = read(saved)
    expect(input).toEqual(original)
    expect(after.pending).toEqual([])
    expect(after.ignored.map(event => event.tempId)).toEqual([id])
    expect(after.draft.status).toBe('已拒绝')
    expect(after.input.selection).toMatchObject({ eventTempIds: [], timePointTempIds: [], rejectedTempIds: [] })
    expect(saved.extractionDrafts[0]).toMatchObject({ acceptedEntityTempIds: [], rejectedEntityTempIds: [], commitOperationIds: [] })
    expect(saved.sources[0].status).toBe(input.sources[0].status)
    expect(saved.tasks).toEqual([])
    expect(saved.events).toEqual([])
    const restored = read(decide(saved, id, 'restored'))
    expect(restored.draft.status).toBe('待确认')
    expect(restored.pending).toMatchObject([{ tempId: id, selected: false }])
    expect(restored.ignored).toEqual([])
    expect(restored.input.selection?.eventTempIds).toEqual([])
    expect(restored.feedback.map(entry => entry.correctedKind)).toEqual(['ignored', 'restored'])
  })

  it('finishes and reopens the remaining event without rejecting a previously confirmed source', () => {
    const first = commit(prepare('4月8日17点提交报名表。请于4月9日下午参加答辩。'))
    const before = read(first)
    expect(before.draft.status).toBe('部分确认')
    const id = before.pending[0].tempId
    const saved = decide(first, id, 'ignored')
    expect(read(saved).draft.status).toBe('已确认')
    expect(read(saved).pending).toEqual([])
    expect(saved.sources[0].status).toBe('confirmed')
    const restored = decide(saved, id, 'restored')
    expect(read(restored).draft.status).toBe('部分确认')
    expect(read(restored).view.tasks).toEqual(before.view.tasks)
    expect(restored.timePoints).toEqual(first.timePoints)
    expect(restored.historyRecords).toEqual(first.historyRecords)
    expect(restored.extractionDrafts[0].acceptedEntityTempIds).toEqual(first.extractionDrafts[0].acceptedEntityTempIds)
    expect(restored.events).toHaveLength(0)
  })

  it('uses the exact draft and event IDs when titles match, and keeps ignoring an event despite a stale checkbox', () => {
    const input = prepare('4月8日14点参加答辩。4月9日14点参加答辩。')
    const [first, second] = read(input).pending
    expect(first.title).toBe(second.title)
    const saved = decide(input, first.tempId, 'ignored')
    const { feedback, draft } = read(saved)
    expect(pendingEvents(draft, [], [{ ...feedback[0], draftId: 'other' }])).toHaveLength(2)
    expect(ignoredEvents(draft, [], [{ ...feedback[0], action: 'modified' }])).toEqual([])
    const stale = structuredClone(draft)
    stale.recognitionResult!.events[0].selected = true
    const selection = reviewPlanInput(stale, [], undefined, feedback).selection!
    expect(selection.eventTempIds).toEqual([second.tempId])
    expect(selection.timePointTempIds).toEqual([second.startTimePointTempId])
    const committed = commit(saved)
    const after = read(committed)
    expect(after.events.map(event => event.id)).toEqual(['event:review:' + second.tempId])
    expect(after.ignored.map(event => event.tempId)).toEqual([first.tempId])
    expect(after.pending).toEqual([])
    const restored = read(decide(committed, first.tempId, 'restored'))
    expect(restored.pending).toMatchObject([{ tempId: first.tempId, selected: false }])
    expect(restored.input.selection?.eventTempIds).toEqual([])
    const checked = structuredClone(restored.draft)
    checked.recognitionResult!.events[0].selected = true
    expect(reviewPlanInput(checked, restored.events, undefined, restored.feedback).selection?.eventTempIds).toEqual([first.tempId])
  })

  it('blocks stale, duplicate, archived and already committed decisions without adding feedback', () => {
    const input = prepare('4月8日14点参加答辩。')
    const { draft, pending } = read(input)
    const id = pending[0].tempId
    const { events } = read(commit(input))
    const { feedback } = read(decide(input, id, 'ignored'))
    const archived = { ...draft, workflowStatus: 'archived' as const }
    expect(pendingEvents(archived, [])).toEqual([])
    expect(ignoredEvents(archived, [], feedback)).toEqual([])
    expect(ignoredEvents(draft, events, feedback)).toEqual([])
    expect(pendingEvents(draft, [{ ...events[0], id: 'event:other:' + id }])).toHaveLength(1)
    for (const result of [
      setEventDisposition(draft, [], feedback, id, 'ignored'),
      setEventDisposition(draft, [], [], id, 'restored'),
      setEventDisposition(draft, [], [], 'missing', 'ignored'),
      setEventDisposition(archived, [], feedback, id, 'restored'),
      setEventDisposition(draft, events, [], id, 'ignored'),
      setEventDisposition(draft, events, feedback, id, 'restored'),
    ]) {
      expect(result.error).toBeTruthy()
      expect(result.feedback).toBeUndefined()
      expect(result.draft === draft || result.draft === archived).toBe(true)
    }
  })
})
