import { describe, expect, it } from 'vitest'
import { applyDomainCommitPlan, buildDomainCommitPlan, type DomainCommitSelection } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import type { WorkspaceV8 } from '../domain/v2/types'
import { buildLocalRecognition } from './pipeline'
import { includeConfirmedPrerequisites } from './reviewDependencies'
import { reviewSelection, tasksOf } from './reviewSelection'
import { isolatedReviewFacts } from './reviewShared'
import { buildReviewPlan } from './reviewState'

const now = '2026-03-08T00:00:00.000Z'
const later = '2026-03-09T08:30:00.000Z'
const draftId = 'review'

function prepare() {
  const content = '4月8日17点提交报名表。4月9日17点上传授权书。4月10日17点上传作品。4月12日14点参加答辩。'
  const result = buildLocalRecognition({
    sourceType: 'text', sourceTitle: '手动粘贴消息', content, projects: [],
    referenceTime: new Date(now), timezone: 'Asia/Shanghai',
  })
  const tasks = tasksOf(result)
  const point = result.timePoints[0]
  const material = result.materials[0]
  result.materials = [material]
  result.timePoints = result.timePoints.filter(entry => entry === point || entry.type === 'event_start')
  material.relatedTaskTempIds = tasks.map(task => task.tempId)
  point.relatedTaskTempIds = tasks.map(task => task.tempId)
  for (const task of tasks) {
    task.timePointTempIds = [point.tempId]
    task.materialTempIds = [material.tempId]
  }
  const base = createGoldenWorkspaceV8()
  const workspace: WorkspaceV8 = {
    ...base,
    sources: base.sources.map(source => ({ ...source, status: 'needs_review' })),
    sourceVersions: base.sourceVersions.map(version => ({ ...version, rawText: content })),
    extractionDrafts: [{
      id: draftId, recognitionRunId: base.recognitionRuns[0].id, status: 'needs_review', result,
      acceptedEntityTempIds: [], rejectedEntityTempIds: [], commitOperationIds: [], createdAt: now, updatedAt: now,
    }],
    projects: [], milestones: [], workPackages: [], tasks: [], materials: [], timePoints: [],
    events: [], evidenceRefs: [], historyRecords: [], reminderRecords: [],
  }
  return { workspace, result, tasks, point, material }
}

function selected(workspace: WorkspaceV8, ...indexes: number[]) {
  const draft = workspaceV8ToLegacyView(workspace).drafts[0]
  return reviewSelection(draft.recognitionResult!, indexes.map(index => draft.items[index]), 'single')
}

function plan(workspace: WorkspaceV8, selection: DomainCommitSelection, date = later) {
  const input = isolatedReviewFacts(workspace, draftId, selection)
  const included = includeConfirmedPrerequisites(input.workspace, draftId, input.selection)
  return buildDomainCommitPlan(input.workspace, draftId, included, date)
}

describe('partial confirmations of shared review facts', () => {
  it('restores subsequent task links without rewriting previously accepted entities, history or the source graph', () => {
    const { workspace, result, tasks, point, material } = prepare()
    tasks[1].dependencyTempIds = [tasks[0].tempId]
    const first = selected(workspace, 0)
    const unchanged = isolatedReviewFacts(workspace, draftId, first)
    expect(unchanged.workspace).toBe(workspace)
    expect(unchanged.selection).toBe(first)
    const saved = applyDomainCommitPlan(workspace, plan(workspace, first, now), now)
    Object.assign(saved.materials[0], { name: '修订报名表', status: 'ready' })
    saved.timePoints[0].normalizedValue = '2026-04-04T10:00:00+08:00'
    const request = selected(saved, 1)
    const snapshot = structuredClone({ saved, request })
    const second = plan(saved, request)
    const committed = applyDomainCommitPlan(saved, second, later)
    const view = workspaceV8ToLegacyView(committed)
    expect(view.tasks[1].deadline).toBe(point.normalizedValue)
    expect(view.tasks[1].materials.map(entry => entry.name)).toEqual([material.name])
    expect(view.tasks[1].dependencyIds).toEqual([view.tasks[0].id])
    expect(committed.materials[1]).toMatchObject({
      relatedTaskIds: [view.tasks[1].id], deadlineTimePointId: committed.timePoints[1].id, status: 'missing',
    })
    expect(committed.timePoints[1]).toMatchObject({
      relatedTaskIds: [view.tasks[1].id], relatedMaterialIds: [committed.materials[1].id],
      rawText: point.rawText, legacyData: { evidenceIds: point.evidenceIds },
    })
    expect(committed.materials[0]).toEqual(snapshot.saved.materials[0])
    expect(committed.timePoints[0]).toEqual(snapshot.saved.timePoints[0])
    expect(committed.historyRecords).toEqual(expect.arrayContaining(snapshot.saved.historyRecords))
    expect(committed.extractionDrafts[0].result).toEqual(result)
    expect({ saved, request }).toEqual(snapshot)
    expect(applyDomainCommitPlan(committed, second, later)).toBe(committed)
    const retry = plan(committed, request)
    expect(retry.operationId).toBe(second.operationId)
    expect(applyDomainCommitPlan(committed, retry, later)).toBe(committed)

    const third = applyDomainCommitPlan(committed, buildReviewPlan(committed, draftId, selected(committed, 2)), later)
    expect(third.materials).toHaveLength(3)
    expect(third.timePoints).toHaveLength(3)
    expect(third.materials[2].relatedTaskIds).toEqual([third.tasks[2].id])
    expect(third.timePoints[2].relatedTaskIds).toEqual([third.tasks[2].id])
    expect(workspaceV8ToLegacyView(third).tasks[2].deadline).toBe(point.normalizedValue)
  })

  it('keeps facts shared within each batch, including when a later row is confirmed first', () => {
    const { workspace, point } = prepare()
    const saved = applyDomainCommitPlan(workspace, plan(workspace, selected(workspace, 2)), now)
    const next = plan(saved, selected(saved, 0, 1))
    const committed = applyDomainCommitPlan(saved, next, later)
    expect(committed.materials).toHaveLength(2)
    expect(committed.timePoints).toHaveLength(2)
    const owners = committed.tasks.slice(1).map(task => task.id)
    expect(committed.materials[1].relatedTaskIds).toEqual(owners)
    expect(committed.timePoints[1].relatedTaskIds).toEqual(owners)
    expect(workspaceV8ToLegacyView(committed).tasks.every(task =>
      task.materials.length === 1 && task.deadline === point.normalizedValue)).toBe(true)
    expect(plan(committed, selected(saved, 1, 0)).operationId).toBe(next.operationId)
  })

  it('does not attach a new date or material to a previously confirmed prerequisite', () => {
    const { workspace, tasks } = prepare()
    tasks[1].dependencyTempIds = [tasks[0].tempId]
    const partial = { ...selected(workspace, 0), timePointTempIds: [], materialTempIds: [] }
    const saved = applyDomainCommitPlan(workspace, plan(workspace, partial), now)
    const next = applyDomainCommitPlan(saved, plan(saved, selected(saved, 1)), later)
    expect(next.materials[0].relatedTaskIds).toEqual([next.tasks[1].id])
    expect(next.timePoints[0].relatedTaskIds).toEqual([next.tasks[1].id])
    expect(workspaceV8ToLegacyView(next).tasks[0].deadline).toBe('')
    expect(workspaceV8ToLegacyView(next).tasks[0].materials).toEqual([])
  })

  it('reserves an occupied identifier and reuses the same replacement on retry', () => {
    const { workspace } = prepare()
    const saved = applyDomainCommitPlan(workspace, plan(workspace, selected(workspace, 0)), now)
    const request = selected(saved, 1)
    const occupied = isolatedReviewFacts(saved, draftId, request).selection.materialTempIds[0]
    saved.materials.push({
      ...saved.materials[0], id: 'material:' + draftId + ':' + occupied,
      legacyData: { recognitionTempId: occupied }, name: '已确认的其他材料',
    })
    saved.extractionDrafts[0].acceptedEntityTempIds.push(occupied)
    const next = plan(saved, request)
    expect(next.create.materials[0].id).not.toBe(saved.materials[1].id)
    const committed = applyDomainCommitPlan(saved, next, later)
    expect(committed.materials[1]).toEqual(saved.materials[1])
    expect(committed.materials[2].relatedTaskIds).toEqual([committed.tasks[1].id])
    expect(plan(committed, request).operationId).toBe(next.operationId)
  })

  it('rewires a fresh date to an isolated material while retaining unselected materials outside the plan', () => {
    const { workspace, material } = prepare()
    const partial = { ...selected(workspace, 0), timePointTempIds: [] }
    const saved = applyDomainCommitPlan(workspace, plan(workspace, partial), now)
    const request = selected(saved, 1)
    const input = isolatedReviewFacts(saved, draftId, request)
    expect(input.selection.timePointTempIds).toEqual(request.timePointTempIds)
    expect(input.selection.materialTempIds).not.toEqual([material.tempId])
    const next = applyDomainCommitPlan(saved, plan(saved, request), later)
    expect(next.materials[1].deadlineTimePointId).toBe(next.timePoints[0].id)
    expect(next.timePoints[0].relatedMaterialIds).toEqual([next.materials[1].id])
    const final = plan(next, { ...selected(next, 2), materialTempIds: [] })
    expect(final.create.materials).toEqual([])
    expect(final.create.timePoints[0].relatedMaterialIds).toEqual([])
  })

  it('isolates both endpoints of a second event without duplicating an already accepted event', () => {
    const { workspace, result } = prepare()
    const start = result.timePoints.find(point => point.type === 'event_start')!
    const end = { ...start, type: 'event_end' as const, tempId: 'end', normalizedValue: '2026-04-12T16:00:00+08:00' }
    result.timePoints.push(end)
    const event = result.events[0]
    event.endTimePointTempId = end.tempId
    const laterEvent = { ...event, tempId: 'another-event', title: '旁听展示' }
    result.events.push(laterEvent)
    const first = reviewSelection({ ...result, events: [event] }, [])
    const saved = applyDomainCommitPlan(workspace, plan(workspace, first), now)
    const before = structuredClone(saved)
    const request = reviewSelection({ ...result, events: [laterEvent] }, [])
    const second = plan(saved, request)
    const committed = applyDomainCommitPlan(saved, second, later)
    expect(committed.tasks).toHaveLength(0)
    expect(committed.events).toHaveLength(2)
    expect(committed.timePoints).toHaveLength(4)
    const added = committed.events[1]
    expect(added.startTimePointId).toBe(committed.timePoints[2].id)
    expect(added.endTimePointId).toBe(committed.timePoints[3].id)
    expect(committed.timePoints.slice(2).every(point => point.eventId === added.id)).toBe(true)
    expect(committed.timePoints.slice(0, 2)).toEqual(before.timePoints)
    expect(committed.events[0]).toEqual(before.events[0])
    expect(workspaceV8ToLegacyView(committed).events.map(entry => entry.startAt)).toEqual([start.normalizedValue, start.normalizedValue])
    expect(plan(committed, request).operationId).toBe(second.operationId)
    expect(saved).toEqual(before)
  })
})
