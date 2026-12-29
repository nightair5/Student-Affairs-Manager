import { describe, expect, it } from 'vitest'
import { CapturePersistenceService } from '../domain/v2/capture'
import { commitDomainPlan } from '../domain/v2/domainCommit'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import { validateWorkspaceV8 } from '../domain/v2/validators/workspaceValidator'
import { confirmedContext } from './confirmedContext'
import { buildLocalRecognition } from './pipeline'
import { buildReviewPlan, reviewDraft, reviewPlanInput } from './reviewState'

const now = '2026-08-08T09:00:00.000Z'
const pending = '9月3日14点到16点参加安全培训，地点另行通知，别忘了巡查记录。'
const check = '地点待核对，展开查看原文'

async function saveEvents(rawText: string) {
  const store = new MemoryWorkspaceRecordStore()
  const repo = new CanonicalWorkspaceRepository(store)
  await repo.save({
    schemaVersion: 8, workspace: { id: 'local', title: '匿名回放', createdAt: now, updatedAt: now },
    settings: { defaultTimezone: 'Asia/Shanghai', locale: 'zh-CN' },
    projects: [], sources: [], sourceVersions: [], recognitionRuns: [], extractionDrafts: [], milestones: [],
    workPackages: [], tasks: [], materials: [], timePoints: [], events: [], evidenceRefs: [], changeProposals: [],
    historyRecords: [], reminderRecords: [], preferences: { onboardingCompletedAt: null }, migrationMetadata: [], savedAt: now,
  })
  const title = '匿名活动安排'
  const { handle } = await new CapturePersistenceService(repo).captureAndRecognize({
    operationId: 'venue', sourceType: 'text', title, rawText, provider: 'local-rules',
    modelName: 'local-rules', promptVersion: null, pipelineVersion: 'test', now,
  }, async () => buildLocalRecognition({
    sourceType: 'text', sourceTitle: title, content: rawText,
    projects: [], timezone: 'Asia/Shanghai', referenceTime: new Date(now),
  }))
  const current = (await repo.load())!
  const view = workspaceV8ToLegacyView(current)
  const draft = reviewDraft(view.drafts[0], current.extractionDrafts[0], [], view.events)
  const input = reviewPlanInput(draft, view.events)
  expect(input.error).toBe('')
  const plan = buildReviewPlan(current, handle.draftId, input.selection!)
  const saved = await commitDomainPlan(repo, plan, now)
  await commitDomainPlan(repo, plan, now)
  const back = (await new CanonicalWorkspaceRepository(store).load())!
  expect(back).toEqual(saved)
  expect(validateWorkspaceV8(back).issues).toEqual([])
  return back
}

describe('confirmed event venues', () => {
  it('distinguishes same-name events under one heading and keeps resolved locations untouched', async () => {
    const workspace = await saveEvents('初赛：9月4日14点到16点参加答辩，地点另行通知。'
      + '初赛：9月6日14点到16点参加答辩，地点：综合楼或实验楼。初赛：9月8日14点到16点参加答辩，地点：实验楼。')
    const before = structuredClone(workspace)
    const { venueChecks, stageLabels } = confirmedContext(workspace)
    expect(workspace.events.map(e => e.location)).toEqual([null, null, '实验楼'])
    expect(workspace.events.map(e => stageLabels.get(e.id))).toEqual(['初赛', '初赛', '初赛'])
    expect(workspace.events.map(e => venueChecks.get(e.id))).toEqual(['地点待通知', check, undefined])
    expect(workspace).toEqual(before)
    const [first, second] = workspace.events
    workspace.evidenceRefs.find(ref => ref.quotedText === first.description)!.sourceVersionId = 'other'
    expect([...confirmedContext(workspace).venueChecks]).toEqual([[second.id, check]])
  })

  it('handles a conflict contained in the event quote and never treats a missing location as pending on its own', async () => {
    const workspace = await saveEvents('9月4日14点到16点在综合楼和图书馆参加讲座。9月8日15点到17点参加讲座。')
    const { venueChecks } = confirmedContext(workspace)
    expect(workspace.events.map(e => venueChecks.get(e.id))).toEqual([check, undefined])
    const result = workspace.extractionDrafts[0].result!
    const note = result.ambiguities.find(a => a.field === '活动地点')!
    note.evidenceIds = result.events[1].evidenceIds
    expect(confirmedContext(workspace).venueChecks.size).toBe(0)
    expect(confirmedContext(null).venueChecks.size).toBe(0)
  })

  it('does not interpret a conjunction in a shared talk title as two venues', async () => {
    const workspace = await saveEvents('9月4日14点在综合楼和图书馆参加科学与艺术讲座。9月8日15点参加科学与艺术讲座。')
    expect(workspace.events.map(e => confirmedContext(workspace).venueChecks.get(e.id))).toEqual([check, undefined])
    const result = workspace.extractionDrafts[0].result!
    const note = result.ambiguities.find(a => a.field === '活动地点')!
    note.evidenceIds = result.events[1].evidenceIds
    expect(confirmedContext(workspace).venueChecks.size).toBe(0)
  })

  it('keeps meeting reminders while discarding stale, unconfirmed or untrusted venue information', async () => {
    const workspace = await saveEvents(pending)
    const [event] = workspace.events
    const context = confirmedContext(workspace)
    expect(context.eventNotes.get(event.id)).toBe('别忘了巡查记录')
    expect(context.venueChecks.get(event.id)).toBe('地点待通知')
    const changes: Array<(w: typeof workspace) => void> = [
      w => { w.events[0].location = '图书馆' },
      w => { w.sources[0].currentVersionId = 'updated' },
      w => { w.recognitionRuns[0].provider = 'deepseek' },
      w => { w.extractionDrafts[0].status = 'archived' },
      w => { w.extractionDrafts[0].acceptedEntityTempIds = [] },
      w => { w.extractionDrafts[0].result!.events[0].description = '另一场活动' },
      w => { w.extractionDrafts[0].result!.evidence = w.extractionDrafts[0].result!.evidence.filter(e => e.quote !== event.description) },
      w => { w.extractionDrafts[0].result!.ambiguities.find(a => a.field === '活动地点')!.message = '请转发通知' },
      w => { w.extractionDrafts[0].result!.evidence = w.extractionDrafts[0].result!.evidence.filter(e => e.quote !== '地点另行通知') },
      w => { w.sourceVersions[0].rawText = '9月3日14点到16点参加安全培训。' },
    ]
    for (const change of changes) {
      const altered = structuredClone(workspace)
      change(altered)
      expect(confirmedContext(altered).venueChecks.size).toBe(0)
    }
  })
})
