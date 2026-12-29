import type { WorkspaceV8 } from '../domain/v2/types'
import { applyDomainCommitPlan } from '../domain/v2/domainCommit'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { buildCalendarAgenda } from '../lib/calendarEvents'
import { buildReviewPlan, reviewDraft, reviewPlanInput } from './reviewState'
import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function recognize(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '通知', projects: [],
    referenceTime: new Date('2026-08-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(ref => content.includes(ref.quote))).toBe(true)
  return { ...result, tasks: tasksOf(result), notes: result.ambiguities.filter(a => a.field === '会前材料') }
}

const meeting = '10月8日15:30综合楼214开班会'

describe('meeting materials without a stated action', () => {
  it.each(['别忘了上月班级检查记录', '记得报名表', '别忘了签到表', '请记得汇报稿', '别忘了  本周工作记录'])('quotes %s without creating a task or borrowing the event time', reminder => {
    const result = recognize(meeting + '，' + reminder + '，还要说一下整改进度。')
    expect(result.notes).toHaveLength(1)
    const [note] = result.notes
    expect(note.message).toContain(reminder)
    expect(note.message).not.toMatch(/携带|必须|提交/u)
    expect(result.evidence.find(e => e.id === note.evidenceIds[0])?.quote).toBe(reminder)
    expect(result.events).toMatchObject([{ title: '班会', description: meeting, selected: true }])
    expect(result.events[0].evidenceIds).toContain(note.evidenceIds[0])
    expect(result.tasks).toMatchObject([{ title: '说一下整改进度', selected: true, timePointTempIds: [] }])
    expect(result.materials).toEqual([])
    expect(result.timePoints).toMatchObject([{ type: 'event_start', normalizedValue: '2026-10-08T15:30:00+08:00' }])
    expect(result.timePoints[0].evidenceIds).not.toContain(note.evidenceIds[0])
  })

  it.each([
    ['别忘了准备上月检查记录', '准备', '上月检查记录'],
    ['记得带签到表', '带', '签到表'],
    ['记得带上月检查记录', '带', '上月检查记录'],
    ['别忘了带上周交流记录', '带', '上周交流记录'],
    ['记得带上学生证', '带上', '学生证'],
    ['请记得出示参会证', '出示', '参会证'],
  ])('keeps the explicit action in %s', (instruction, actionVerb, actionObject) => {
    const result = recognize(meeting + '，' + instruction + '。')
    expect(result.notes).toEqual([])
    expect(result.tasks).toMatchObject([{ actionVerb, actionObject, inferenceLevel: 'explicit', selected: true, timePointTempIds: [] }])
    expect(result.materials).toMatchObject([{ name: actionObject, relatedTaskTempIds: [result.tasks[0].tempId] }])
    expect(result.timePoints.map(t => t.type)).toEqual(['event_start'])
  })

  it.each([
    '，别忘了设备目录。', '，别忘了设备清单仅供参考。', '，别忘了工作记录，不用带。',
    '，别忘了资料可自带。', '，别忘了自愿提交的报告。', '，别忘了签到表可选。',
    '，别忘了上月记录，无需提交。', '，别忘了带上可选材料。', '，不用带学生证。',
    '。别忘了上月工作记录。', '\n别忘了上月工作记录。', '，另有安排，别忘了上月记录。',
  ])('does not make a task or attach an unrelated note across %s', suffix => {
    const result = recognize(meeting + suffix)
    expect(result.notes).toEqual([])
    expect(result.tasks).toEqual([])
    expect(result.materials).toEqual([])
  })

  it('associates the reminder only with the immediately preceding meeting', () => {
    const result = recognize('10月8日9点开例会。' + meeting + '，别忘了上月工作记录。')
    expect(result.events).toHaveLength(2)
    expect(result.notes).toHaveLength(1)
    expect(result.events[0].evidenceIds).not.toContain(result.notes[0].evidenceIds[0])
    expect(result.events[1].evidenceIds).toContain(result.notes[0].evidenceIds[0])
  })
})

const now = '2026-08-08T00:00:00.000Z'
const timezone = 'Asia/Shanghai'

function staged(content: string): WorkspaceV8 {
  const { tasks, notes, ...result } = recognize(content)
  expect(tasks).toEqual([])
  expect(notes).toHaveLength(1)
  return {
    schemaVersion: 8, workspace: { id: 'memory', title: '匿名回放', createdAt: now, updatedAt: now },
    settings: { defaultTimezone: timezone, locale: 'zh-CN' },
    preferences: { onboardingCompletedAt: null },
    sources: [{
      id: 'source', workspaceId: 'memory', currentVersionId: 'version', type: 'text', status: 'needs_review',
      title: '通知', createdAt: now, updatedAt: now,
    }],
    sourceVersions: [{ id: 'version', sourceId: 'source', versionNo: 1, contentHash: null, rawText: content, rawTextRef: null, createdAt: now }],
    recognitionRuns: [{
      id: 'run', sourceVersionId: 'version', provider: 'local-rules', modelName: result.modelName, promptVersion: result.promptVersion,
      schemaVersion: result.schemaVersion, pipelineVersion: 'local', status: 'succeeded', startedAt: now, completedAt: now,
      durationMs: null, tokenUsage: null, qualityFlags: [], errorCode: null,
    }],
    extractionDrafts: [{
      id: 'review', recognitionRunId: 'run', status: 'needs_review', result,
      acceptedEntityTempIds: [], rejectedEntityTempIds: [], commitOperationIds: [], createdAt: now, updatedAt: now,
    }],
    projects: [], milestones: [], workPackages: [], tasks: [], events: [], materials: [], timePoints: [],
    evidenceRefs: [], historyRecords: [], reminderRecords: [], changeProposals: [], migrationMetadata: [], savedAt: now,
  }
}

function toggleAndReload(workspace: WorkspaceV8, selected: boolean) {
  const view = workspaceV8ToLegacyView(workspace)
  const draft = reviewDraft(view.drafts[0], workspace.extractionDrafts[0])
  const result = draft.recognitionResult!
  const changed = { ...draft, recognitionResult: { ...result, events: result.events.map(event => ({ ...event, selected })) } }
  const saved = mergeLegacyViewIntoWorkspaceV8(workspace, { ...view, drafts: [changed] })
  return JSON.parse(JSON.stringify(saved)) as WorkspaceV8
}

describe('materials mentioned next to a single dated event', () => {
  it.each([
    ['10月10日14:00参加安全会议', '别忘了巡查记录'],
    ['10月10日14:00参加安全培训', '别忘了巡查记录'],
    ['10月10日14:00参加结项答辩', '别忘了身份证件'],
    ['10月10日14:00参加培训', '请记得 签到表'],
    ['10月10日14:00参加答辩', '别忘了本周签到记录'],
  ])('keeps distinct evidence through selection, confirmation and readback for %s', (eventText, note) => {
    const off = toggleAndReload(staged(eventText + '，' + note + '。'), false)
    expect(reviewPlanInput(workspaceV8ToLegacyView(off).drafts[0], []).selection?.eventTempIds).toEqual([])
    const on = toggleAndReload(off, true)
    const draft = workspaceV8ToLegacyView(on).drafts[0]
    const selection = reviewPlanInput(draft, []).selection!
    expect(selection.eventTempIds).toHaveLength(1)
    expect(selection.taskTempIds).toEqual([])
    expect(selection.materialTempIds).toEqual([])
    const saved = applyDomainCommitPlan(on, buildReviewPlan(on, draft.id, selection), now)
    const loaded = JSON.parse(JSON.stringify(saved)) as WorkspaceV8
    const result = loaded.extractionDrafts[0].result!
    const reminder = result.ambiguities.find(a => a.field === '会前材料')!
    const event = loaded.events[0]
    expect(event.description).toBe(eventText)
    expect(event.legacyData?.evidenceIds).toEqual(expect.arrayContaining(reminder.evidenceIds))
    expect(loaded.evidenceRefs).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceVersionId: 'version', quotedText: eventText }),
      expect.objectContaining({ sourceVersionId: 'version', quotedText: note,
        legacyData: expect.objectContaining({ recognitionEvidenceId: reminder.evidenceIds[0] }) }),
    ]))
    expect(result.timePoints[0].evidenceIds).not.toContain(reminder.evidenceIds[0])
    expect(loaded.tasks).toEqual([])
    expect(loaded.materials).toEqual([])
    const view = workspaceV8ToLegacyView(loaded)
    const { entries } = buildCalendarAgenda(view.tasks, view.events, ['2026-10-10'], timezone)
    expect(entries).toMatchObject([{ kind: 'event', event: { id: event.id, description: eventText } }])
  })

  it.each([
    '10月10日14点参加培训，16点参加答辩，别忘了证件。',
    '10月10日14点参加培训和答辩，别忘了证件。',
    '10月10日14点参加培训，另有安排，别忘了记录。',
    '10月10日14点参加答辩。别忘了记录。',
    '10月10日14点参加培训，别忘了工作记录，非必需。',
    '10月10日14点参加答辩，别忘了证件；非必需。',
    '10月10日14点参加会议，别忘了证件？',
    '10月10日14点参加培训，别忘了工作记录，无须携带。',
    '10月10日14点参加答辩，别忘了签到表，可选。',
    '10月10日14点参加培训，别忘了其他活动的证件。',
    '10月10日14点参加答辩，别忘了下周培训的证件。',
    '10月10日14点参加培训，别忘了巡查记录。10月10日14点参加培训，别忘了证件。',
  ])('does not assign a distant, unclear or optional reminder in %s', source => {
    const r = recognize(source)
    expect(r.events.length).toBeGreaterThan(0)
    expect(r.notes).toEqual([])
    expect(r.tasks).toEqual([])
  })

  it.each([
    ['10月10日14点参加培训，别忘了上传个人报告。', '上传个人报告'],
    ['10月10日14点参加答辩，记得带签到表。', '带签到表'],
    ['10月10日14点参加培训，记得提交报名表。', '提交报名表'],
    ['10月10日14点参加培训，记得携带下周答辩的记录。', '携带下周答辩的记录'],
  ])('does not replace the required task with a note in %s', (source, title) => {
    const r = recognize(source)
    expect(r.notes).toEqual([])
    expect(r.tasks.map(t => t.title)).toEqual([title])
    expect(r.tasks[0].selected).toBe(true)
  })

  it('keeps the separate deadline of a later upload mentioning another meeting', () => {
    const r = recognize('10月10日14:00参加培训，别忘了10月11日前上传答辩记录。')
    expect(r.notes).toEqual([])
    expect(r.tasks.map(t => t.title)).toEqual(['上传答辩记录'])
    expect(r.timePoints.filter(p => r.tasks[0].timePointTempIds.includes(p.tempId)).map(t => t.normalizedValue)).toEqual(['2026-10-11'])
  })

  it('does not attach the event evidence to a later independent task', () => {
    const r = recognize('10月10日14:00参加答辩，别忘了身份证件，10月11日上传报告。')
    expect(r.notes).toHaveLength(1)
    expect(r.events[0].evidenceIds).toContain(r.notes[0].evidenceIds[0])
    expect(r.tasks[0].evidenceIds).not.toContain(r.notes[0].evidenceIds[0])
    expect(r.tasks[0].title).toBe('上传报告')
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-10-10T14:00:00+08:00', '2026-10-11'])
  })

  it('retains the right event anchor when identical reminder words occur twice', () => {
    const r = recognize('10月10日14:00参加培训，别忘了体检表。10月11日16:00参加例会，别忘了体检表。')
    expect(r.notes).toHaveLength(2)
    for (const [index, event] of r.events.entries()) {
      expect(r.notes[index].evidenceIds).toContain(event.evidenceIds[0])
      expect(r.notes[index].evidenceIds).not.toContain(r.events[1 - index].evidenceIds[0])
    }
  })

  it('anchors an adjacent note to the correct event across separate sentences', () => {
    const r = recognize('10月10日14:00参加培训。10月11日16:00参加答辩，别忘了证件。')
    expect(r.notes).toHaveLength(1)
    expect(r.events[0].evidenceIds).not.toContain(r.notes[0].evidenceIds[0])
    expect(r.events[1].evidenceIds).toContain(r.notes[0].evidenceIds[0])
  })
})
