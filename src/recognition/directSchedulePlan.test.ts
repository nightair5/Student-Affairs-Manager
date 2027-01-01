import { describe, expect, it } from 'vitest'
import { CapturePersistenceService } from '../domain/v2/capture'
import { applyDomainCommitPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import type { ParsedSuggestion } from '../types'
import { directSchedulePlan } from './directSchedulePlan'
import { buildManualEntry, manualEntryText } from './manualEntry'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewFacts'
import { reviewDraft } from './reviewState'
import type { RecognitionResult } from './types'

const timezone = 'Asia/Shanghai'
const now = '2027-01-01T10:00:00+08:00'

function parse(content: string) {
  return buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '快速粘贴', referenceTime: new Date(now),
    projects: [], tasks: [], timezone,
  })
}

async function capture(content: string, result: RecognitionResult = parse(content)) {
  const repository = new CanonicalWorkspaceRepository(new MemoryWorkspaceRecordStore())
  await repository.save(createGoldenWorkspaceV8())
  const service = new CapturePersistenceService(repository)
  const { handle } = await service.captureAndRecognize({
    operationId: 'direct', sourceType: 'text', title: '通知', rawText: content,
    provider: result.modelName === 'manual-entry' ? 'manual' : result.modelName === 'local-rules' ? 'local-rules' : 'deepseek',
    modelName: result.modelName, promptVersion: result.promptVersion, pipelineVersion: 'test', now,
  }, async () => result)
  const canonical = (await repository.load())!
  const view = workspaceV8ToLegacyView(canonical)
  const draft = reviewDraft(view.drafts.find(item => item.id === handle.draftId)!,
    canonical.extractionDrafts.find(item => item.id === handle.draftId), view.recognitionFeedback, view.events)
  const run = () => directSchedulePlan(canonical, draft, view.events, view.recognitionFeedback)
  return { canonical, draft, view, run }
}

describe('direct scheduling of a newly submitted notice', () => {
  it.each(['适用条件', '暂定时间'])('checks secondary evidence for %s without blocking a shared heading', async field => {
    const content = '通知。1月18日提交申请。1月19日参加答辩。'
    const result = parse(content)
    const [task] = tasksOf(result)
    const [event] = result.events
    const heading = 'notice-heading'
    result.evidence.push({ id: heading, sourceId: 'pending-source', field: 'title', quote: '通知', quotedText: '通知' })
    task.evidenceIds.unshift(heading)
    event.evidenceIds.unshift(heading)
    const target = field === '适用条件' ? task : event
    result.ambiguities.push({ id: 'uncertain', field, message: '请核对', options: [], evidenceIds: [heading, target.evidenceIds[1]] })
    const { run } = await capture(content, result)
    const { plan, remaining } = run()
    expect(remaining).toBe(1)
    expect(plan?.create.tasks).toHaveLength(target === task ? 0 : 1)
    expect(plan?.create.events).toHaveLength(target === task ? 1 : 0)
    result.ambiguities[0].evidenceIds = [heading]
    expect((await capture(content, result)).run().plan).toBeNull()
  })

  it('keeps an explicit preparation linked to a verified event without making its start a deadline', async () => {
    const content = '请明天下午3点前提交讲座报名表，后天下午2点在学院报告厅参加讲座，请携带学生证。'
    const result = parse(content)
    const task = tasksOf(result).find(item => item.actionVerb === '携带')!
    const start = result.timePoints.find(item => item.type === 'event_start')!
    result.modelName = 'simulated'
    task.timePointTempIds = [start.tempId]
    start.relatedTaskTempIds = [task.tempId]
    start.relatedMaterialTempIds = task.materialTempIds
    const { run, draft } = await capture(content, result)
    expect(draft.items.find(item => item.suggestion.id === task.tempId)?.suggestion.deadline).toBe('')
    const { plan, remaining } = run()
    expect(remaining).toBe(0)
    expect(plan?.create.tasks).toHaveLength(2)
    expect(plan?.create.events).toHaveLength(1)
    expect(plan?.create.timePoints.filter(item => item.type.endsWith('_deadline'))).toHaveLength(1)
    expect(plan?.create.materials.find(item => item.name === '学生证')?.deadlineTimePointId).toBeNull()
    start.needsConfirmation = true
    const uncertain = await capture(content, result)
    expect(uncertain.run().plan?.create.tasks).toMatchObject([{ title: '提交讲座报名表' }])
  })

  it('creates a due task and a separate event, keeps the original data intact and does not reapply a batch', async () => {
    const { canonical, draft, view, run } = await capture('请明天下午3点前提交报名表，并在后天14:00到学院报告厅参加说明会。')
    const before = structuredClone(canonical)
    const { plan, remaining } = run()
    expect(remaining).toBe(0)
    expect(plan?.create.tasks).toMatchObject([{ title: '提交报名表' }])
    expect(plan?.create.events).toMatchObject([{ title: '参加说明会' }])
    expect(plan?.create.materials).toMatchObject([{ name: '报名表' }])
    expect(canonical).toEqual(before)
    const saved = applyDomainCommitPlan(canonical, plan!)
    expect(applyDomainCommitPlan(saved, plan!)).toBe(saved)
    expect(directSchedulePlan(saved, draft, view.events, view.recognitionFeedback).plan).toBeNull()
    const loaded = workspaceV8ToLegacyView(saved)
    expect(loaded.tasks.at(-1)?.deadline).toBe('2027-01-02T15:00:00+08:00')
    expect(loaded.events.at(-1)?.startAt).toBe('2027-01-03T14:00:00+08:00')
    expect(saved.tasks.slice(0, before.tasks.length)).toEqual(before.tasks)
  })

  it('accepts an event-only meeting with both endpoints, without creating a project or extra task', async () => {
    const content = '学生工作会议将于1月18日14:00至16:00在报告厅举行。'
    const result = parse(content)
    result.projectMatch.decision = 'new_project'
    const { run } = await capture(content, result)
    const { plan } = run()
    expect(plan?.create).toMatchObject({ tasks: [], projects: [], events: [{ location: '报告厅' }] })
    expect(plan?.create.timePoints.map(point => point.normalizedValue))
      .toEqual(['2027-01-18T14:00:00+08:00', '2027-01-18T16:00:00+08:00'])
  })

  it('keeps plain dates as dates and an undated task as a todo, without guessing a time', async () => {
    const { run } = await capture('1月18日提交申请。1月19日参加答辩。请上传成绩单。')
    const { plan, remaining } = run()
    expect(remaining).toBe(0)
    expect(plan?.create.tasks).toHaveLength(2)
    expect(plan?.create.events).toHaveLength(1)
    expect(plan?.create.timePoints).toMatchObject([
      { normalizedValue: '2027-01-18', precision: 'date_only' },
      { normalizedValue: '2027-01-19', precision: 'date_only' },
    ])
  })

  it('keeps uncertain dates, optional attendance and unresolved material choices pending independently', async () => {
    const { canonical, run } = await capture('1月18日提交申请。请于下周提交成绩单。请于1月20日提交成绩单、在读证明二选一。答辩时间另行通知。')
    const { plan, remaining } = run()
    expect(remaining).toBe(3)
    expect(plan?.create).toMatchObject({ tasks: [{ title: '提交申请' }], events: [], materials: [] })
    expect(plan?.rejectedEntityTempIds).toEqual([])
    const loaded = workspaceV8ToLegacyView(applyDomainCommitPlan(canonical, plan!))
    expect(loaded.drafts[0].items.map(item => item.status)).toEqual(['已确认', '待确认', '待确认'])
  })

  it('never treats an optional, inferred or unticked item as permission', async () => {
    const content = '请提交电子版申请。请上传成绩单。请填写登记表。'
    const result = parse(content)
    const [first, second, third] = tasksOf(result)
    first.inferenceLevel = 'optional_suggestion'
    second.inferenceLevel = 'strong_inference'
    third.selected = false
    const { run } = await capture(content, result)
    expect(run()).toMatchObject({ plan: null, remaining: 3 })
  })

  it('keeps an inverted time range and an invalid calendar date out of an otherwise valid schedule', async () => {
    const content = '1月18日9点至11点参加培训。1月19日参加答辩。1月20日提交报名表。'
    const result = parse(content)
    result.timePoints[1].normalizedValue = '2027-01-18T08:00:00+08:00'
    result.timePoints[3].normalizedValue = '2027-02-30'
    const { run } = await capture(content, result)
    const { plan, remaining } = run()
    expect(remaining).toBe(2)
    expect(plan?.create).toMatchObject({
      tasks: [], events: [{ title: '参加答辩' }], timePoints: [{ normalizedValue: '2027-01-19' }],
    })
  })

  it('leaves cyclic links pending and does not reuse an undone or stale capture', async () => {
    const content = '请提交电子版申请。请上传成绩单。请填写登记表。'
    const result = parse(content)
    const [first, second] = tasksOf(result)
    first.dependencyTempIds = [second.tempId]
    second.dependencyTempIds = [first.tempId]
    const { run, draft, canonical } = await capture(content, result)
    expect(run().plan?.create.tasks).toMatchObject([{ title: '填写登记表' }])
    const record = canonical.extractionDrafts.find(row => row.id === draft.id)!
    record.legacyData = { directScheduleUndoneAt: now }
    expect(run().plan).toBeNull()
    record.legacyData = {}
    draft.updatedAt = '2027-01-04T00:00:00Z'
    expect(run().plan).toBeNull()
  })

  it('isolates broken evidence, dependent actions and conflicting dates without losing a separate event', async () => {
    const content = '请提交电子版申请。请上传成绩单。请填写登记表。1月19日参加答辩。'
    const result = parse(content)
    result.modelName = 'deepseek-v4-flash'
    const [first, second, third] = tasksOf(result)
    result.evidence.find(ref => first.evidenceIds.includes(ref.id))!.quotedText = '无此原文'
    second.dependencyTempIds = [first.tempId]
    result.conflicts.push({ type: 'deadline', message: '时间冲突', id: 'clash', requiresDecision: true,
      entityTempIds: [third.tempId], evidenceIds: third.evidenceIds })
    const { run } = await capture(content, result)
    const { plan, remaining } = run()
    expect(remaining).toBe(3)
    expect(plan?.create).toMatchObject({ tasks: [], events: [{ title: '参加答辩' }] })
  })

  it('resolves dependencies in either order without silently attaching to an older project', async () => {
    const content = '请提交电子版申请。请上传成绩单。'
    const result = parse(content)
    const [first, second] = tasksOf(result)
    first.dependencyTempIds = [second.tempId]
    result.projectMatch = { ...result.projectMatch, decision: 'existing_project', matchedProjectId: 'project-competition' }
    const { run } = await capture(content, result)
    const { plan, remaining } = run()
    expect(remaining).toBe(0)
    expect(plan?.create.tasks.map(task => task.projectId)).toEqual([null, null])
    expect(plan?.create.tasks[0].dependencyIds).toEqual([plan?.create.tasks[1].id])
    expect(plan?.create.projects).toEqual([])
  })

  it('saves the original manually supplied fields in the same transaction', async () => {
    const input: ParsedSuggestion = {
      id: 'manual-task', title: '准备汇报', nextAction: '整理讲稿', category: '课程', deadline: '2027-01-18T16:00',
      estimatedMinutes: 55, priority: '高', description: '课程汇报', materials: ['讲稿'], evidence: '手填', confidence: '高',
    }
    const raw = manualEntryText(input)
    const { run } = await capture(raw, buildManualEntry(input, raw, timezone))
    const { plan } = run()
    expect(plan?.create.tasks).toMatchObject([{
      title: input.title, description: input.description, nextAction: input.nextAction, estimatedMinutes: input.estimatedMinutes,
      legacyData: { category: input.category, prioritySuggestion: 'high' },
    }])
    expect(plan?.create.timePoints[0].normalizedValue).toBe(input.deadline)
    expect(plan?.create.materials[0].name).toBe('讲稿')
  })

  it('leaves an informational notice in the source library only', async () => {
    const { run } = await capture('系统维护通知，仅供知悉，无需操作。')
    expect(run()).toMatchObject({ plan: null, remaining: 0 })
  })
})
