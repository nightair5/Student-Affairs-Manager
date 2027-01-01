import { describe, expect, it } from 'vitest'
import { CapturePersistenceService } from '../domain/v2/capture'
import { directScheduleBatches, undoDirectSchedule } from '../domain/v2/directScheduleUndo'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import { completeDay, pendingDay } from './completeDay'
import { buildLocalRecognition } from './pipeline'
import { reviewDraft } from './reviewState'

const text = '14号安排：8:40领取登记表，11:30前填写申请表，17:20前提交回执。'
const now = '2026-02-01T04:30:00.000Z'
const month = '2027-04'

async function capture() {
  const repo = new CanonicalWorkspaceRepository(new MemoryWorkspaceRecordStore())
  await repo.save(createGoldenWorkspaceV8())
  const result = buildLocalRecognition({
    content: text, sourceType: 'text', sourceTitle: '通知', referenceTime: new Date(now),
    projects: [], tasks: [], timezone: 'Asia/Shanghai',
  })
  // Offline simulation of a provider returning independent tasks, one question per clock.
  result.modelName = 'deepseek-v4-flash'
  result.standaloneTasks = result.milestones.flatMap(stage => stage.tasks)
  result.milestones = []
  const heading = result.standaloneTasks[0].evidenceIds[0]
  result.ambiguities = result.timePoints.map((point, index) => {
    point.confidence = 0.9
    const quoteId = result.standaloneTasks[index].evidenceIds[0]
    point.evidenceIds = index ? [quoteId, heading] : [heading]
    point.rawText = result.evidence.find(row => row.id === quoteId)!.quote
    return {
      id: 'date-' + index, field: '日期', options: [], evidenceIds: [...point.evidenceIds],
      message: '原文只写了“14号”，请核对“' + point.rawText + '”对应的月份。',
    }
  })
  const { handle } = await new CapturePersistenceService(repo).captureAndRecognize({
    operationId: 'one-month', sourceType: 'text', title: '通知', rawText: text,
    provider: 'deepseek', modelName: result.modelName, promptVersion: result.promptVersion, pipelineVersion: 'test', now,
  }, async () => result)
  const before = (await repo.load())!
  const view = workspaceV8ToLegacyView(before)
  const draft = reviewDraft(view.drafts.find(item => item.id === handle.draftId)!,
    before.extractionDrafts.find(item => item.id === handle.draftId), view.recognitionFeedback, view.events)
  return { repo, before, view, draft }
}

describe('single month on a fresh schedule receipt', () => {
  it('writes all three times and one correction together, rejects duplicate clicks and undoes only this batch', async () => {
    const { repo, draft, before, view } = await capture()
    expect(pendingDay(draft, text)?.items).toHaveLength(3)
    const saved = await completeDay(repo, draft, text, month)
    const batch = directScheduleBatches(saved).find(row => row.draftId === draft.id)!
    const after = workspaceV8ToLegacyView(saved)
    expect(batch.taskIds).toHaveLength(3)
    expect(after.tasks.filter(task => batch.taskIds.includes(task.id)).map(task => task.deadline).sort())
      .toEqual(['2027-04-14T08:40', '2027-04-14T11:30', '2027-04-14T17:20'])
    expect(after.recognitionFeedback).toHaveLength(view.recognitionFeedback.length + 1)
    expect(saved.sourceVersions).toEqual(before.sourceVersions)
    await expect(completeDay(repo, draft, text, month)).rejects.toThrow('DIRECT_SCHEDULE_CHANGED')
    expect(await repo.load()).toEqual(saved)
    const restored = await undoDirectSchedule(repo, draft.id)
    expect(restored.tasks).toEqual(before.tasks)
    expect(restored.timePoints).toEqual(before.timePoints)
    expect(restored.sourceVersions).toEqual(before.sourceVersions)
    expect(restored.events).toEqual(before.events)
    await expect(completeDay(repo, draft, text, month)).rejects.toThrow('DIRECT_SCHEDULE_CHANGED')
  })

  it('leaves all records intact if the month, source, selection or draft no longer matches', async () => {
    const { repo, draft, before } = await capture()
    await expect(completeDay(repo, draft, text, '2026-13')).rejects.toThrow('INVALID_SCHEDULE_DATE')
    await expect(completeDay(repo, draft, text.replace('8:40', '8:10'), month)).rejects.toThrow('DIRECT_SCHEDULE_CHANGED')
    await expect(completeDay(repo, { ...draft, updatedAt: '2026-01-01' }, text, month)).rejects.toThrow('DIRECT_SCHEDULE_CHANGED')
    draft.items[1].selected = false
    expect(pendingDay(draft, text)).toBeUndefined()
    await expect(completeDay(repo, draft, text, month)).rejects.toThrow('DIRECT_SCHEDULE_CHANGED')
    expect(await repo.load()).toEqual(before)
  })
})
