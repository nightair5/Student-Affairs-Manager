import { describe, expect, it } from 'vitest'
import { applyDomainCommitPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import type { WorkspaceV8 } from '../domain/v2/types'
import { buildCalendarAgenda } from '../lib/calendarEvents'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { buildReviewPlan, reviewDraft, reviewPlanInput } from './reviewState'
import { isRecognitionResult } from './schema'

const now = '2026-03-08T00:00:00.000Z'
const timezone = 'Asia/Shanghai'

function parse(content: string) {
  return buildLocalRecognition({
    sourceType: 'text', sourceTitle: '通知', content, projects: [], referenceTime: new Date(now), timezone,
  })
}

describe('event attendance and optional preparation notes', () => {
  it.each([
    ['摄影工作坊为自愿参加，9月20日14:30在实验室A105举行；参加者可自带照片。', '摄影工作坊', '实验室A105'],
    ['笔记本可以自带，不是必须。9月20日14:30机房A102有培训，是否参加自愿。', '培训', '机房A102'],
    ['交流会定于9月20日14:30在机房A102举行，本活动自愿报名，参会人员可自带统计表。', '交流会', '机房A102'],
    ['想参加摄影工作坊的可去，9月20日14:30实验室A105；有照片就带，没有也没事。', '摄影工作坊', '实验室A105'],
    ['想参加摄影工作坊的可去，9 月 20 日 14:30 实验室 A105；有照片就带，没有也没事。', '摄影工作坊', '实验室 A105'],
    ['讲座定于9月20日14:30在报告厅举行，本活动自愿报名，笔记本为可选材料。', '讲座', '报告厅'],
  ])('keeps the original note on the event through review and calendar readback for %s', (content, title, location) => {
    const result = parse(content)
    expect(isRecognitionResult(result)).toBe(true)
    expect(tasksOf(result)).toEqual([])
    expect(result.materials).toEqual([])
    expect(result.events).toMatchObject([{ title, description: content, location, selected: false, inferenceLevel: 'optional_suggestion' }])
    const [event] = result.events
    expect(result.evidence.filter(ref => event.evidenceIds.includes(ref.id)).map(ref => ref.quote)).toContain(content)
    expect(result.timePoints).toMatchObject([{
      tempId: event.startTimePointTempId, type: 'event_start', normalizedValue: '2026-09-20T14:30:00+08:00',
      relatedTaskTempIds: [], relatedMaterialTempIds: [],
    }])
    expect(content).toContain(result.timePoints[0].rawText)
    const base = createGoldenWorkspaceV8()
    const workspace: WorkspaceV8 = {
      ...base, sources: base.sources.map(source => ({ ...source, status: 'needs_review' })),
      sourceVersions: base.sourceVersions.map(version => ({ ...version, rawText: content })),
      extractionDrafts: [{
        id: 'review', recognitionRunId: base.recognitionRuns[0].id, status: 'needs_review', result,
        acceptedEntityTempIds: [], rejectedEntityTempIds: [], commitOperationIds: [], createdAt: now, updatedAt: now,
      }],
      projects: [], milestones: [], workPackages: [], tasks: [], materials: [], timePoints: [],
      events: [], evidenceRefs: [], historyRecords: [], reminderRecords: [],
    }
    const view = workspaceV8ToLegacyView(workspace)
    const draft = structuredClone(reviewDraft(view.drafts[0], workspace.extractionDrafts[0]))
    expect(reviewPlanInput(draft, []).selection).toMatchObject({ eventTempIds: [], timePointTempIds: [] })
    draft.recognitionResult!.events[0].selected = true
    const saved = mergeLegacyViewIntoWorkspaceV8(workspace, { ...view, drafts: [draft] })
    const restored = workspaceV8ToLegacyView(saved).drafts[0]
    const selection = reviewPlanInput(restored, []).selection!
    const plan = buildReviewPlan(saved, draft.id, selection)
    const committed = applyDomainCommitPlan(saved, plan, now)
    expect(applyDomainCommitPlan(committed, plan, now)).toBe(committed)
    expect(committed.tasks).toEqual([])
    expect(committed.materials).toEqual([])
    expect(committed.projects).toEqual([])
    expect(committed.evidenceRefs.map(ref => ref.quotedText)).toContain(content)
    expect(committed.timePoints).toMatchObject([{ eventId: committed.events[0].id, taskId: null, materialId: null }])
    const back = workspaceV8ToLegacyView(committed)
    const agenda = buildCalendarAgenda(back.tasks, back.events, ['2026-09-20'], timezone)
    expect(agenda.byDate.get('2026-09-20')).toMatchObject([{
      kind: 'event', start: { time: '14:30' }, event: { title, description: content, location },
    }])
  })

  it('keeps compulsory attendance selected when only a handout is optional', () => {
    const text = '全体同学必须于9月20日14:30参加讲座，参加者可自带讲义。'
    const result = parse(text)
    expect(result.events).toMatchObject([{ selected: true, inferenceLevel: 'explicit', description: text }])
    expect(result.materials).toEqual([])
    expect(tasksOf(result)).toEqual([])
  })

  it.each([
    '9月20日14:30参加讲座，另一个活动自愿报名。',
    '9月20日14:30参加讲座，本活动并非自愿报名。',
    '9月20日14:30参加讲座，参加者不可自带电脑。',
    '9月20日14:30参加讲座，禁止自带电脑。',
    '9月20日14:30参加讲座。\n练习数据为可选材料。',
    '9月20日14:30参加讲座。\n本活动自愿报名。',
  ])('does not absorb unrelated, negated or separate paragraph instructions in %s', text => {
    expect(parse(text).events).toMatchObject([{ selected: true, description: '9月20日14:30参加讲座' }])
  })

  it.each([
    '想参加摄影工作坊的可去，9月20日14:30禁止进入实验室A105。',
    '想参加摄影工作坊的可去，9月20日14:30已取消机房A101。',
    '想参加摄影工作坊的可去，9月20日14:30下一场活动在机房A101。',
    '想参加摄影工作坊的可去。9月20日14:30实验室A105。',
  ])('does not use a cancellation or a separate statement as the venue or time in %s', text => {
    const result = parse(text)
    expect(result.events).toMatchObject([{ selected: false, location: null, startTimePointTempId: null }])
    expect(result.timePoints).toEqual([])
  })

  it('does not guess which of two events a note refers to', () => {
    const result = parse('9月20日14:30参加讲座。9月21日14:30参加培训，参加者可自带笔记本。')
    expect(result.events.map(event => event.description)).toEqual(['9月20日14:30参加讲座', '9月21日14:30参加培训'])
  })

  it('keeps a separately required item and a later submission distinct from the event', () => {
    const result = parse('9月20日14:30参加讲座，参加者须携带学生证。9月21日17点提交听课报告。')
    expect(result.events[0].description).toBe('9月20日14:30参加讲座')
    expect(tasksOf(result).map(task => task.title)).toEqual(['携带学生证', '提交听课报告'])
    expect(result.materials.map(material => material.name)).toEqual(['学生证', '听课报告'])
    expect(result.timePoints.map(point => point.type)).toEqual(['event_start', 'submission_deadline'])
  })
})
