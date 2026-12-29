import { describe, expect, it } from 'vitest'
import type { ExtractionDraft } from '../types'
import { buildLocalRecognition, recognitionToLegacySuggestions } from './pipeline'
import { tasksOf } from './reviewSelection'
import { reviewPlanInput } from './reviewState'
import { isRecognitionResult } from './schema'

function recognize(content: string) {
  const referenceTime = new Date('2026-03-08T08:00:00+08:00')
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知', referenceTime, timezone: 'Asia/Shanghai', projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  for (const ref of result.evidence) expect(content).toContain(ref.quote)
  const tasks = tasksOf(result)
  const now = referenceTime.toISOString()
  const draft: ExtractionDraft = {
    id: 'after', sourceId: 'notice', recognitionResult: result, status: '待确认', createdAt: now, updatedAt: now,
    items: recognitionToLegacySuggestions(result).map(suggestion => ({
      suggestion, id: suggestion.id, status: '待确认', updatedAt: now,
      selected: tasks.find(t => t.tempId === suggestion.id)?.selected,
    })),
  }
  return { ...result, tasks, draft, input: reviewPlanInput(draft, []) }
}

describe('meeting time used as context for a separate task', () => {
  it.each([
    ['今天17点开会后提交讲义', '提交讲义'],
    ['今天17点至18点开会后提交讲义', '提交讲义'],
    ['今天17点在礼堂开班会后请上传报告', '上传报告'],
    ['今天17点开会之后提交反馈表', '提交反馈表'],
    ['今天17点开会结束后交反馈表', '交反馈表'],
    ['今天17点召开会议后请提交报告', '提交报告'],
  ])('does not confirm the event clock as a deadline in %s', (body, title) => {
    const r = recognize(body + '。')
    expect(r.tasks).toMatchObject([{ title, description: body, selected: true, timePointTempIds: [] }])
    expect(r.evidence.some(e => r.tasks[0].evidenceIds.includes(e.id) && e.quote === body)).toBe(true)
    expect(r.draft.items[0].suggestion.deadline).toBe('')
    expect(r.input.error).toBe('')
    expect(r.input.selection?.taskTempIds).toEqual([r.tasks[0].tempId])
    expect(r.input.selection?.timePointTempIds).toEqual([])
    expect(r.input.selection?.taskOverrides?.[r.tasks[0].tempId]?.deadline).toBeUndefined()
  })

  it.each(['讲座结束', '培训', '答辩', '考试', '面试结束', '工作坊', '演出', '开题答辩', '学术交流会'])(
    'does not use a %s start as a deadline after the activity', name => {
      const quote = '今天17点' + name + '后请提交报告'
      const g = recognize(quote + '。')
      expect(g.events).toHaveLength(0)
      expect(g.tasks).toMatchObject([{ title: '提交报告', description: quote, timePointTempIds: [] }])
      expect(g.timePoints).toEqual([])
    },
  )

  it.each([
    ['今天17点至18点参加答辩前提交报告', '2026-03-08T17:00:00+08:00'],
    ['今天17点讲座后明天12点前提交报告', '2026-03-09T12:00:00+08:00'],
    ['今天17点开会后第二天12点前提交报告', '2026-03-09T12:00:00+08:00'],
    ['今天17点前提交考试后总结', '2026-03-08T17:00:00+08:00'],
  ])('preserves one stated deadline in %s', (body, normalizedValue) => {
    const g = recognize(body + '。')
    expect(g.tasks).toHaveLength(1)
    expect(g.timePoints).toMatchObject([{ type: 'submission_deadline', normalizedValue, selected: true }])
    expect(g.events).toEqual([])
  })

  it('keeps an explicit attendance action independent from the following task', () => {
    const g = recognize('今天17点参加讲座后上传笔记。')
    expect(g.events).toMatchObject([{ title: '参加讲座', selected: true }])
    expect(g.tasks).toMatchObject([{ title: '上传笔记', timePointTempIds: [] }])
    expect(g.timePoints).toMatchObject([{ type: 'event_start', rawText: '今天17点' }])
  })

  it.each(['今天17点开会前后提交讲义', '今天17点开会后第2天12点前提交讲义'])('requires review for a vague offset in %s', text => {
    const g = recognize(text + '。')
    expect(g.tasks).toMatchObject([{ title: '提交讲义' }])
    expect(g.timePoints).toMatchObject([{ normalizedValue: null, needsConfirmation: true, selected: false }])
    expect(g.input.error).toContain('截止时间')
  })

  it('keeps the independently stated appointment when confirming all or only the action', () => {
    const r = recognize('今天17点开会，会后提交报告。')
    expect(r.events).toMatchObject([{ title: '开会', selected: true }])
    expect(r.tasks).toMatchObject([{ title: '提交报告', timePointTempIds: [] }])
    expect(r.timePoints).toMatchObject([{ type: 'event_start', rawText: '今天17点' }])
    expect(r.input.selection?.timePointTempIds).toEqual([r.events[0].startTimePointTempId])
    const only = reviewPlanInput(r.draft, [], r.draft.items[0].id)
    expect(only.error).toBe('')
    expect(only.selection?.timePointTempIds).toEqual([])
  })

  it.each([
    '今天17点开会，结束后两天内交反馈表。',
    '今天17点开会后两天内交反馈表。',
    '今天17点开会结束后2天内交反馈表。',
  ])('preserves an unresolved duration and requires review in %s', content => {
    const r = recognize(content)
    expect(r.tasks).toMatchObject([{ title: '交反馈表' }])
    const deadlines = r.timePoints.filter(point => point.relatedTaskTempIds.includes(r.tasks[0].tempId))
    expect(deadlines).toMatchObject([{
      type: 'submission_deadline', normalizedValue: null, needsConfirmation: true, selected: false,
    }])
    expect(deadlines[0].rawText).toMatch(/(?:两|2)天内/u)
    expect(r.draft.items[0].suggestion.deadline).toBe('')
    expect(r.input.error).toContain('截止时间')
    expect(r.input.selection).toBeUndefined()
  })

  it.each([
    ['今天17点开会后请于明天10点前提交报告。', '2026-03-09T10:00:00+08:00'],
    ['今天17点开会之前提交申请表。', '2026-03-08T17:00:00+08:00'],
    ['今天17点至18点开会结束前提交报告。', '2026-03-08T18:00:00+08:00'],
    ['今天17点前提交会后报告。', '2026-03-08T17:00:00+08:00'],
    ['今天17点前提交开会后总结。', '2026-03-08T17:00:00+08:00'],
  ])('respects a genuine submission boundary in %s', (content, normalizedValue) => {
    const r = recognize(content)
    expect(r.timePoints).toMatchObject([{ type: 'submission_deadline', normalizedValue, selected: true }])
    expect(r.input.error).toBe('')
    expect(r.input.selection?.timePointTempIds).toEqual([r.timePoints[0].tempId])
  })

  it.each([
    ['今天17点开会前两小时提交报告。', '开会前两小时'],
    ['今天17点开会前一天交报名表。', '开会前一天'],
    ['今天17点开会前1小时内提交报告。', '开会前1小时内'],
    ['今天17点开会结束前提交报告。', '开会结束前'],
    ['今天17点开会后第2天提交报告。', '开会后第2天'],
  ])('keeps an unresolved duration or end reference pending in %s', (content, rawText) => {
    const r = recognize(content)
    expect(r.timePoints).toMatchObject([{
      type: 'submission_deadline', rawText, selected: false, needsConfirmation: true, normalizedValue: null,
    }])
    expect(r.draft.items[0].suggestion.deadline).toBe('')
    expect(r.input.error).toContain('截止时间')
  })

  it('uses the start rather than the end of a before-meeting interval', () => {
    const r = recognize('今天17点至18点开会之前提交报告。')
    expect(r.timePoints).toMatchObject([{ type: 'submission_deadline', normalizedValue: '2026-03-08T17:00:00+08:00' }])
    expect(r.input.error).toBe('')
  })

  it.each(['今天17点开会后8点前提交报告。', '今天17点开会前18点提交报告。'])('asks to check a conflicting task clock in %s', content => {
    const r = recognize(content)
    expect(r.timePoints).toMatchObject([{ normalizedValue: null, needsConfirmation: true, selected: false }])
    expect(r.input.error).toContain('截止时间')
  })

  it('keeps a following audience restriction on the task', () => {
    const r = recognize('今天17点开会后入围团队请提交报名表。')
    expect(r.tasks).toMatchObject([{ title: '提交报名表', selected: false, timePointTempIds: [] }])
    expect(r.input.selection?.taskTempIds).toEqual([])
  })

  it.each([
    '今天17点开会后无需提交讲义。', '今天17点开会后由老师提交反馈表。',
    '老师今天17点开会后提交反馈表。', '今天17点老师开会后提交反馈表。',
    '今天17点不用开会后提交反馈表。', '今天17点无需开会后提交申请表。',
    '今天17点开会后提交材料吗？', '今天17点开会后提交的报告。',
  ])('does not assign %s to the student', content => {
    expect(recognize(content).tasks).toEqual([])
  })
})

describe('separate dated actions and meeting-relative deadlines', () => {
  const first = '今天16点提交报告'
  const firstAt = '2026-03-08T16:00:00+08:00'

  it.each(['并', '并于', '并且', '并同时', '并 '])('does not pass the report deadline through %s to a post-meeting task', join => {
    const next = '明天18点开会后提交讲义'
    const r = recognize(first + join + next + '。')
    expect(r.events).toEqual([])
    expect(r.tasks).toMatchObject([
      { title: '提交报告', description: first, timePointTempIds: [r.timePoints[0]?.tempId], selected: true },
      { title: '提交讲义', dependencyTempIds: [], timePointTempIds: [], selected: true },
    ])
    expect(r.tasks[1].description).toContain(next)
    expect(r.timePoints).toMatchObject([{ normalizedValue: firstAt, selected: true }])
    expect(r.input.selection?.timePointTempIds).toEqual([r.timePoints[0].tempId])
    expect(r.draft.items[1].suggestion.deadline).toBe('')
  })

  it.each([
    ['明天18点开会之前提交讲义', '2026-03-09T18:00:00+08:00'],
    ['明天18点至19点开会结束前提交讲义', '2026-03-09T19:00:00+08:00'],
    ['明天18点开会后后天12点前提交讲义', '2026-03-10T12:00:00+08:00'],
    ['明天18点前提交讲义', '2026-03-09T18:00:00+08:00'],
  ])('binds only the second deadline in %s', (body, due) => {
    const r = recognize(first + '并' + body)
    expect(r.tasks.map(t => t.title)).toEqual(['提交报告', '提交讲义'])
    expect(r.timePoints).toMatchObject([{ normalizedValue: firstAt, selected: true }, { normalizedValue: due, selected: true }])
    expect(r.tasks.map(t => t.timePointTempIds)).toEqual(r.timePoints.map(t => [t.tempId]))
  })

  it.each(['然后', '后再', '再'])('keeps an explicit dependency across %s without borrowing a clock', join => {
    const r = recognize(first + join + '明天18点开会后上传笔记')
    expect(r.tasks).toMatchObject([
      { title: '提交报告' },
      { title: '上传笔记', dependencyTempIds: [r.tasks[0]?.tempId], timePointTempIds: [] },
    ])
    expect(r.timePoints).toMatchObject([{ normalizedValue: firstAt }])
  })

  it('keeps explicit attendance separate from the work on either side', () => {
    const r = recognize(first + '并明天18点参加讲座后上传笔记')
    expect(r.events).toMatchObject([{ title: '参加讲座', selected: true }])
    expect(r.tasks).toMatchObject([{ title: '提交报告' }, { title: '上传笔记', timePointTempIds: [] }])
    expect(r.timePoints).toMatchObject([
      { type: 'submission_deadline', normalizedValue: firstAt },
      { type: 'event_start', normalizedValue: '2026-03-09T18:00:00+08:00' },
    ])
  })

  it('keeps a lead time pending instead of treating the meeting as the deadline', () => {
    const r = recognize(first + '并明天18点开会前两小时提交讲义')
    expect(r.tasks.map(t => t.title)).toEqual(['提交报告', '提交讲义'])
    expect(r.timePoints).toMatchObject([
      { normalizedValue: firstAt, selected: true },
      { rawText: '开会前两小时', normalizedValue: null, selected: false, needsConfirmation: true },
    ])
  })

  it.each(['无需提交讲义', '老师提交讲义', '提交的讲义'])('keeps the first task without assigning %s', tail => {
    const r = recognize(first + '并明天18点开会后' + tail)
    expect(r.tasks).toMatchObject([{ title: '提交报告', selected: true }])
    expect(r.timePoints).toMatchObject([{ normalizedValue: firstAt, selected: true }])
  })

  it('does not split an eligibility condition or invent a requirement from a prohibition', () => {
    const phrase = first + '并明天18点开会后提交讲义'
    expect(recognize(phrase + '的同学请上传照片').tasks).toMatchObject([{ title: '上传照片', selected: false }])
    expect(recognize('无需' + phrase).tasks).toEqual([])
  })

  it('keeps a genuinely shared time on two joined tasks', () => {
    const r = recognize(first + '并上传附件')
    expect(r.tasks.map(t => t.title)).toEqual(['提交报告', '上传附件'])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual([firstAt, firstAt])
  })
})
