import { describe, expect, it } from 'vitest'
import { CapturePersistenceService } from '../domain/v2/capture'
import { setEventRemoved } from '../domain/v2/directEventRemoval'
import { applyDomainCommitPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import type { WorkspaceV8 } from '../domain/v2/types'
import { directSchedulePlan } from '../recognition/directSchedulePlan'
import { buildLocalRecognition } from '../recognition/pipeline'
import { tasksOf } from '../recognition/reviewFacts'
import { reviewDraft } from '../recognition/reviewState'
import { currentPreparations, preparationLinks } from './eventPreparation'
import { updatedTimePoints, withReviewDeadlines } from './reviewDeadlines'

const now = '2027-01-01T10:00:00+08:00'
const sample = '请明天下午3点前提交讲座报名表，后天下午2点在学院报告厅参加讲座，请携带学生证。'

async function schedule(content: string, simulatedQuote?: string, missingPrerequisite = false) {
  const repository = new CanonicalWorkspaceRepository(new MemoryWorkspaceRecordStore())
  await repository.save(createGoldenWorkspaceV8())
  const result = buildLocalRecognition({
    content: simulatedQuote ?? content, sourceType: 'text', sourceTitle: '通知', referenceTime: new Date(now),
    projects: [], tasks: [], timezone: 'Asia/Shanghai',
  })
  // Simulate a provider citing a whole sentence rather than a single clause.
  // Intentionally offline. Never call a real API in a unit test.
  if (simulatedQuote) {
    result.modelName = 'simulated'
    for (const ref of result.evidence) {
      ref.quotedText = content
      ref.quote = content
      ref.textStart = 0
      ref.textEnd = content.length
    }
  }
  if (missingPrerequisite) {
    const task = tasksOf(result).find(row => row.title === '携带学生证')!
    task.selected = false
    task.userConfirmationRequired = true
    result.ambiguities.push({
      id: 'prerequisite-' + task.tempId, field: '前置任务', message: '前置事项需要核对',
      options: [], evidenceIds: [...task.evidenceIds],
    })
  }
  const { handle } = await new CapturePersistenceService(repository).captureAndRecognize({
    operationId: 'prep', sourceType: 'text', title: '通知', rawText: content,
    provider: simulatedQuote ? 'deepseek' : 'local-rules', modelName: result.modelName, promptVersion: result.promptVersion, pipelineVersion: 'test', now,
  }, async () => result)
  const canonical = (await repository.load())!
  const view = workspaceV8ToLegacyView(canonical)
  const draft = reviewDraft(view.drafts.find(item => item.id === handle.draftId)!,
    canonical.extractionDrafts.find(item => item.id === handle.draftId), view.recognitionFeedback, view.events)
  const { plan } = directSchedulePlan(canonical, draft, view.events, view.recognitionFeedback)
  expect(plan).toBeTruthy()
  const saved = applyDomainCommitPlan(canonical, plan!)
  await repository.save(saved)
  return { saved, repository, canonical, ...plan!.create }
}

function eventPreparation(workspace: WorkspaceV8) {
  const view = workspaceV8ToLegacyView(workspace)
  return currentPreparations(preparationLinks(workspace), withReviewDeadlines(view.tasks, workspace.timePoints))
}

describe('preparation on a saved activity', () => {
  it('keeps explicit carry text with a missing prerequisite visible but separate from accepted tasks', async () => {
    const { saved, repository, tasks, events } = await schedule(sample, sample, true)
    expect(tasks.map(t => t.title)).toEqual(['提交讲座报名表'])
    const before = structuredClone(saved)
    const expected = { taskIds: [tasks[0].id], notes: [], pendingInstructions: ['请携带学生证'] }
    expect(eventPreparation(saved).get(events[0].id)).toEqual(expected)
    expect(saved).toEqual(before)
    const hidden = await setEventRemoved(repository, events[0].id, true)
    expect(eventPreparation(hidden).has(events[0].id)).toBe(false)
    const restored = await setEventRemoved(repository, events[0].id, false)
    expect(eventPreparation(restored).get(events[0].id)).toEqual(expected)
    const draft = saved.extractionDrafts.find(row => row.result?.ambiguities.some(a => a.field === '前置任务'))!
    const id = tasksOf(draft.result!).find(row => row.title === '携带学生证')!.tempId
    draft.rejectedEntityTempIds.push(id)
    expect(eventPreparation(saved).get(events[0].id)).toEqual({ taskIds: [tasks[0].id], notes: [] })
  })

  it('does not transfer pending supplies to a different activity or invent a note from an unverified citation', async () => {
    const multiple = sample + '后天晚上七点参加班会。'
    const { saved, events } = await schedule(multiple, multiple, true)
    expect(events).toHaveLength(2)
    for (const event of events) expect(eventPreparation(saved).get(event.id)?.pendingInstructions).toBeUndefined()
    const one = await schedule(sample, sample, true)
    const draft = one.saved.extractionDrafts.find(row => row.result?.ambiguities.some(a => a.field === '前置任务'))!
    tasksOf(draft.result!).find(row => row.title === '携带学生证')!.evidenceIds = ['unknown']
    expect(eventPreparation(one.saved).get(one.events[0].id)?.pendingInstructions).toBeUndefined()
  })

  it('immediately removes unrelated edits and restores matching tasks without changing their progress', async () => {
    const { saved, events, tasks } = await schedule(sample)
    const id = events[0].id
    const [registration, carry] = tasks
    const links = preparationLinks(saved)
    const view = workspaceV8ToLegacyView(saved)
    const rows = withReviewDeadlines(view.tasks, saved.timePoints)
    const original = structuredClone(saved)
    const edit = (title: string, deadline: string) => rows.map(row => row.id === registration.id
      ? { ...row, title, deadline, status: '已完成' as const } : row)
    const renamed = edit('提交运动会报名表', '2027-01-02T10:00')
    const late = edit(registration.title, '2027-01-03T14:01')
    const early = edit(registration.title, '2027-01-03T13:59')
    expect(currentPreparations(links, renamed).get(id)?.taskIds).toEqual([carry.id])
    expect(currentPreparations(links, late).get(id)?.taskIds).toEqual([carry.id])
    expect(currentPreparations(links, early).get(id)?.taskIds).toEqual([registration.id, carry.id])
    const rescheduled = { ...saved, timePoints: updatedTimePoints(saved, rows, late) }
    expect(eventPreparation(rescheduled)).toEqual(currentPreparations(links, late))
    const reverted = { ...rescheduled, timePoints: updatedTimePoints(rescheduled, late, early) }
    expect(eventPreparation(reverted)).toEqual(currentPreparations(links, early))
    expect(early.find(row => row.id === registration.id)?.status).toBe('已完成')
    expect(saved).toEqual(original)
  })

  it('groups the registration and carry instructions with their original task IDs after a one-click save', async () => {
    const { canonical, saved, repository, events, tasks } = await schedule(sample)
    expect(eventPreparation(canonical).size).toBe(0)
    expect(events.map(item => item.title)).toEqual(['参加讲座'])
    expect(tasks.map(item => item.title)).toEqual(['提交讲座报名表', '携带学生证'])
    const expected = { taskIds: tasks.map(item => item.id), notes: [] }
    const snapshot = structuredClone(saved)
    expect(eventPreparation(saved).get(events[0].id)).toEqual(expected)
    expect(saved).toEqual(snapshot)
    const removed = await setEventRemoved(repository, events[0].id, true)
    expect(eventPreparation(removed).has(events[0].id)).toBe(false)
    expect(removed.tasks).toEqual(saved.tasks)
    const restored = await setEventRemoved(repository, events[0].id, false)
    expect(eventPreparation(restored).get(events[0].id)).toEqual(expected)
  })

  it('recognises an adjoining registration clause and preserves completed task state', async () => {
    const { saved, events, tasks } = await schedule('请明天下午3点前提交报名表，并在后天14:00到学院报告厅参加说明会。')
    tasks[0].status = 'completed'
    expect(eventPreparation(saved).get(events[0].id)?.taskIds).toEqual([tasks[0].id])
    tasks[0].status = 'cancelled'
    expect(eventPreparation(saved).has(events[0].id)).toBe(false)
  })

  it('includes quoted arrival instructions once, without duplicating a saved task or including date and venue', async () => {
    const { saved, events, tasks } = await schedule('后天下午两点在学院报告厅参加讲座，请携带学生证，提前15分钟入场。')
    expect(eventPreparation(saved).get(events[0].id)).toEqual({ taskIds: [tasks[0].id], notes: ['提前15分钟入场'] })
  })

  it('keeps a quoted meeting reminder as a note and never invents a task', async () => {
    const { saved, events, tasks } = await schedule('明天下午3点在会议室开会，记得签到表。')
    expect(tasks).toEqual([])
    expect(eventPreparation(saved).get(events[0].id)).toEqual({ taskIds: [], notes: ['记得签到表'] })
  })

  it('distinguishes exact named activities in one source without transferring the group after deletion', async () => {
    const { saved, events, tasks, repository } = await schedule('请明天下午3点前提交安全讲座报名表，后天下午2点在学院报告厅参加安全讲座。后天下午5点参加音乐会。')
    expect(events).toHaveLength(2)
    expect(eventPreparation(saved).get(events[0].id)?.taskIds).toEqual([tasks[0].id])
    expect(eventPreparation(saved).has(events[1].id)).toBe(false)
    const removed = await setEventRemoved(repository, events[0].id, true)
    expect(eventPreparation(removed).has(events[1].id)).toBe(false)
  })

  it('finds a quoted entry requirement when an offline provider fixture returns an event without a carry task', async () => {
    const notice = '后天下午2点在学院报告厅参加讲座。'
    const { saved, events, tasks } = await schedule(notice + '请携带学生证。', notice)
    expect(tasks).toEqual([])
    expect(eventPreparation(saved).get(events[0].id)).toEqual({ taskIds: [], notes: ['请携带学生证'] })
  })

  it('groups a registration named in a full sentence citation even if a second action mentions the same event', async () => {
    const notice = '请明天下午3点前报名参加讲座，后天下午2点在学院报告厅参加讲座。'
    const { saved, events, tasks } = await schedule(notice, notice)
    expect(eventPreparation(saved).get(events[0].id)).toEqual({ taskIds: [tasks[0].id], notes: [] })
  })

  it('follows an arrival directive and the next carry instruction for the same activity', async () => {
    const { saved, events, tasks } = await schedule('明天下午3点参加讲座。请提前十分钟到场，并携带校园卡。')
    expect(eventPreparation(saved).get(events[0].id)).toEqual({ taskIds: [tasks[0].id], notes: ['请提前十分钟到场'] })
  })

  it.each([
    '后天下午两点在学院报告厅参加讲座，请准备英语作业。',
    '明天下午3点参加讲座，请准备奖学金材料。',
    '明天上午9点提交课程作业，明天下午3点参加讲座。',
    '明天上午9点提交安全讲座报名表，明天下午3点参加讲座。',
    '明天上午9点提交安全讲座报名表，明天下午3点参加就业讲座。',
    '明天下午3点参加讲座，无需携带学生证。',
    '明天下午3点参加讲座，后天下午5点提交讲座报名表。',
    '明天上午9点提交报名表，明天下午3点参加讲座，后天上午9点参加班会。',
    '明天上午9点提交讲座报名表，明天下午3点参加讲座。讲座已取消。',
  ])('does not infer a relationship for %s', async content => {
    const { saved, events } = await schedule(content)
    expect(events.length).toBeGreaterThan(0)
    for (const event of events) expect(eventPreparation(saved).has(event.id)).toBe(false)
  })

  it('refuses stale citations and changed titles', async () => {
    const { saved, events, tasks } = await schedule(sample)
    tasks[0].title = '提交运动会报名表'
    expect(eventPreparation(saved).get(events[0].id)?.taskIds).toEqual([tasks[1].id])
    saved.evidenceRefs = []
    expect(eventPreparation(saved).has(events[0].id)).toBe(false)
  })
})
