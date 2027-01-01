import { describe, expect, it } from 'vitest'
import { directSchedulePlan } from '../../recognition/directSchedulePlan'
import { pendingEvents } from '../../recognition/eventDisposition'
import { buildLocalRecognition } from '../../recognition/pipeline'
import { buildReviewPlan } from '../../recognition/reviewCommit'
import { tasksOf } from '../../recognition/reviewFacts'
import { reviewDraft } from '../../recognition/reviewState'
import { CapturePersistenceService } from './capture'
import { removedEventIds, setEventRemoved } from './directEventRemoval'
import { commitDirectSchedule, directScheduleBatches, undoDirectSchedule } from './directScheduleUndo'
import { commitDomainPlan } from './domainCommit'
import { createGoldenWorkspaceV8 } from './fixtures'
import { workspaceV8ToLegacyView } from './legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from './repository'
import type { WorkspaceV8 } from './types'
import { validateWorkspaceV8 } from './validators/workspaceValidator'

async function createRepository() {
  const repository = new CanonicalWorkspaceRepository(new MemoryWorkspaceRecordStore())
  await repository.save(createGoldenWorkspaceV8())
  return repository
}

async function capture(repository: CanonicalWorkspaceRepository, operationId: string,
  rawText = '请于8月10日18点前提交报名表。8月11日15点参加讲座。') {
  const service = new CapturePersistenceService(repository)
  const handle = await service.beginCapture({
    operationId, sourceType: 'text', title: '匿名比赛通知', rawText, provider: 'local-rules',
    modelName: 'local-rules', promptVersion: null, pipelineVersion: 'test',
  })
  const result = await service.recognize(handle, async () => buildLocalRecognition({
    sourceType: 'text', sourceTitle: '匿名比赛通知', content: rawText, projects: [],
    timezone: 'Asia/Shanghai', referenceTime: new Date('2026-08-08T12:00:00+08:00'),
  }))
  const snapshot = (await repository.load())!
  const plan = buildReviewPlan(snapshot, handle.draftId, {
    taskTempIds: tasksOf(result).map(task => task.tempId),
    materialTempIds: result.materials.map(row => row.tempId),
    timePointTempIds: result.timePoints.map(row => row.tempId),
    eventTempIds: result.events.map(row => row.tempId),
  })
  return { plan, snapshot, ...handle }
}

describe('direct schedule batches', () => {
  it('removes only one event without reopening its suggestion or allowing a batch undo to erase the edit', async () => {
    const repository = await createRepository()
    const { plan, snapshot, draftId } = await capture(repository, 'activities',
      '请于8月10日18点前提交报名表。8月11日15点参加讲座。8月12日9点参加答辩。')
    const saved = await commitDirectSchedule(repository, plan, snapshot)
    const [batch] = directScheduleBatches(saved)
    expect(batch.eventIds).toHaveLength(2)
    expect(batch.taskIds).toHaveLength(1)
    const [first, second] = batch.eventIds
    await setEventRemoved(repository, first, true)
    const hidden = (await repository.load())!
    const view = workspaceV8ToLegacyView(hidden)
    const draft = view.drafts.find(row => row.id === draftId)!
    expect(pendingEvents(draft, view.events, view.recognitionFeedback)).toEqual([])
    expect(removedEventIds(hidden)).toEqual(new Set([first]))
    expect(hidden.historyRecords.at(-1)?.sourceVersionId).toEqual(plan.sourceVersionId)
    expect(hidden.events.find(row => row.id === second)).toEqual(saved.events.find(row => row.id === second))
    expect(hidden.tasks).toEqual(saved.tasks)
    expect(hidden.timePoints).toEqual(saved.timePoints)
    expect(hidden.evidenceRefs).toEqual(saved.evidenceRefs)
    await expect(undoDirectSchedule(repository, draftId)).rejects.toThrow('DIRECT_SCHEDULE_CHANGED')
    expect(await repository.load()).toEqual(hidden)
    const restored = await setEventRemoved(repository, first, false)
    expect(removedEventIds(restored).size).toBe(0)
    expect(directScheduleBatches(hidden)[0].eventAdjusted).toBe(true)
    expect(directScheduleBatches(restored)[0].eventAdjusted).toBe(true)
    await expect(undoDirectSchedule(repository, draftId)).rejects.toThrow('DIRECT_SCHEDULE_CHANGED')
    expect(await repository.load()).toEqual(restored)
  })

  it('stores one receipt per capture and undoes only the chosen batch after export and reload', async () => {
    const repository = await createRepository()
    const { plan, snapshot, draftId, sourceId } = await capture(repository, 'first')
    const once = await commitDirectSchedule(repository, plan, snapshot)
    const repeated = await commitDirectSchedule(repository, plan, snapshot)
    expect(repeated).toEqual(once)
    const [batch] = directScheduleBatches(once)
    expect(batch).toMatchObject({ draftId, sourceId })
    expect(batch.taskIds).toHaveLength(1)
    expect(batch.eventIds).toHaveLength(1)
    expect(once.extractionDrafts[0].legacyData?.directSchedule).not.toHaveProperty('result')
    const second = await capture(repository, 'second')
    const both = await commitDirectSchedule(repository, second.plan, second.snapshot)
    expect(directScheduleBatches(both)).toHaveLength(2)
    const reopened = await createRepository()
    await reopened.save(reopened.importJson(repository.exportJson(both)))
    const reverted = await undoDirectSchedule(reopened, draftId)
    expect(validateWorkspaceV8(reverted).valid).toBe(true)
    expect(directScheduleBatches(reverted).map(item => item.draftId)).toEqual([second.draftId])
    expect(reverted.sources.find(item => item.id === sourceId)?.status).toBe('needs_review')
    expect(reverted.sourceVersions).toEqual(both.sourceVersions)
    expect(reverted.recognitionRuns).toEqual(both.recognitionRuns)
    const restored = workspaceV8ToLegacyView(reverted).drafts.find(row => row.id === draftId)
    expect(restored?.items.map(item => item.status)).toEqual(['待确认'])
    expect(restored?.recognitionResult).toEqual(snapshot.extractionDrafts[0].result)
    for (const key of ['projects', 'milestones', 'workPackages', 'tasks', 'events', 'timePoints', 'materials', 'evidenceRefs'] as const) {
      expect(reverted[key].map(item => item.id)).toEqual([...snapshot[key], ...second.plan.create[key]].map(item => item.id))
    }
    expect(reverted.historyRecords.at(-1)).toMatchObject({ entityId: draftId, action: 'undone' })
    await expect(commitDirectSchedule(reopened, plan, snapshot)).rejects.toThrow('DIRECT_SCHEDULE_CHANGED')
    // An explicit later review may still commit the restored draft normally.
    const saved = await commitDomainPlan(reopened, plan)
    expect(saved.tasks).toHaveLength(both.tasks.length)
    expect(directScheduleBatches(saved)).toHaveLength(1)
  })

  it('can undo a calendar-only notice without manufacturing a task or project', async () => {
    const repository = await createRepository()
    const { plan, snapshot, draftId } = await capture(repository, 'lecture', '8月11日15点参加讲座。')
    const saved = await commitDirectSchedule(repository, plan, snapshot)
    expect(saved.projects).toEqual(snapshot.projects)
    expect(directScheduleBatches(saved)[0].taskIds).toEqual([])
    expect(saved.events).toHaveLength(snapshot.events.length + 1)
    const undone = await undoDirectSchedule(repository, draftId)
    expect(undone.events).toEqual(snapshot.events)
    expect(undone.timePoints).toEqual(snapshot.timePoints)
  })

  it('reopens both saved and pending suggestions after partial local recovery of a failed cloud request', async () => {
    const repository = await createRepository()
    const service = new CapturePersistenceService(repository)
    const rawText = '8月10日提交申请。请于下周提交成绩单。'
    const first = await service.beginCapture({
      operationId: 'fallback', sourceType: 'text', title: '匿名通知', rawText,
      provider: 'deepseek', modelName: null, promptVersion: null, pipelineVersion: 'test',
    })
    await expect(service.recognize(first, async () => { throw new Error('timeout') })).rejects.toThrow('timeout')
    const local = await service.beginRetry(first.sourceId, {
      provider: 'local-rules', modelName: 'local-rules', promptVersion: null, pipelineVersion: 'test',
    })
    await service.recognize(local, async () => buildLocalRecognition({
      sourceType: 'text', sourceTitle: '匿名通知', content: rawText, projects: [],
      timezone: 'Asia/Shanghai', referenceTime: new Date('2026-08-08T12:00:00+08:00'),
    }))
    const snapshot = (await repository.load())!
    const view = workspaceV8ToLegacyView(snapshot)
    const draft = reviewDraft(view.drafts.find(item => item.id === local.draftId)!,
      snapshot.extractionDrafts.find(item => item.id === local.draftId), view.recognitionFeedback, view.events)
    const { plan, remaining } = directSchedulePlan(snapshot, draft, view.events, view.recognitionFeedback)
    expect(remaining).toBe(1)
    const saved = await commitDirectSchedule(repository, plan!, snapshot)
    expect(directScheduleBatches(saved)[0].taskIds).toHaveLength(1)
    const undone = await undoDirectSchedule(repository, local.draftId)
    expect(undone.extractionDrafts.find(item => item.id === first.draftId)?.status).toBe('failed')
    const reopened = workspaceV8ToLegacyView(undone).drafts.find(item => item.id === local.draftId)
    expect(reopened?.items.map(item => item.status)).toEqual(['待确认', '待确认'])
  })

  it('refuses a stale draft and leaves the newer version intact', async () => {
    const repository = await createRepository()
    const { plan, snapshot } = await capture(repository, 'stale')
    const newer = await repository.transaction(current => {
      current.extractionDrafts[0].result!.sourceSummary.title = '更正后的标题'
      return current
    })
    await expect(commitDirectSchedule(repository, plan, snapshot)).rejects.toThrow('DIRECT_SCHEDULE_CHANGED')
    expect(await repository.load()).toEqual(newer)
  })

  const changes: Array<[string, (workspace: WorkspaceV8) => void]> = [
    ['title edit without a new timestamp', w => { w.tasks.at(-1)!.title = '手动改写的任务' }],
    ['event edit', w => { w.events.at(-1)!.location = '新地点' }],
    ['reminder', w => { w.reminderRecords.push({ ...w.reminderRecords[0], id: 'new-reminder', taskId: w.tasks.at(-1)!.id }) }],
    ['another task depending on the batch', w => { w.tasks[0].dependencyIds.push(w.tasks.at(-1)!.id) }],
    ['a proposed change in another project', w => { w.changeProposals.push({
      id: 'new-change', projectId: w.projects[0].id, sourceVersionId: w.sourceVersions[0].id,
      recognitionRunId: null, status: 'draft', changeType: 'UPDATE', conflicts: [],
      changes: [{ entityType: 'task', entityId: w.tasks.at(-1)!.id, fieldPath: 'title', before: null, after: '更正标题' }],
      createdAt: w.savedAt, updatedAt: w.savedAt,
    }) }],
    ['changed receipt', w => { w.extractionDrafts[0].legacyData!.directSchedule = { taskIds: [w.tasks[0].id] } }],
  ]
  it.each(changes)('protects the full batch after %s', async (_, modify) => {
    const repository = await createRepository()
    const { plan, snapshot, draftId } = await capture(repository, 'edit')
    await commitDirectSchedule(repository, plan, snapshot)
    const edited = await repository.transaction(current => {
      modify(current)
      return current
    })
    await expect(undoDirectSchedule(repository, draftId)).rejects.toThrow('DIRECT_SCHEDULE_CHANGED')
    expect(await repository.load()).toEqual(edited)
  })
})
