import { describe, expect, it } from 'vitest'
import type { ExtractionDraft } from '../types'
import { buildLocalRecognition, recognitionToLegacySuggestions } from './pipeline'
import { extractLocalTimes } from './localTime'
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
    id: 'attendance', sourceId: 'notice', recognitionResult: result, status: '待确认', createdAt: now, updatedAt: now,
    items: recognitionToLegacySuggestions(result).map(suggestion => ({
      suggestion, id: suggestion.id, status: '待确认', updatedAt: now,
      selected: tasks.find(t => t.tempId === suggestion.id)?.selected,
    })),
  }
  return { ...result, tasks, input: reviewPlanInput(draft, []) }
}

describe('an attendance request with a time inside its object', () => {
  it.each([
    ['请参加后天15点的说明会', '参加说明会'],
    ['请参加后天15点说明会', '参加说明会'],
    ['请于后天15点参加说明会', '参加说明会'],
    ['请出席后天15点的说明会', '出席说明会'],
    ['请出席后天15点说明会', '出席说明会'],
    ['请参加后天15点的毕业答辩', '参加毕业答辩'],
    ['务必参加后天15点举行的线上培训', '参加线上培训'],
    ['请出席定于后天15点召开的会议', '出席会议'],
  ])('keeps the complete time, title and verbatim evidence in %s', (quote, title) => {
    const r = recognize(quote + '。')
    expect(r.tasks).toEqual([])
    expect(r.events).toMatchObject([{ title, description: quote, selected: true, endTimePointTempId: null }])
    const [event] = r.events
    expect(r.timePoints).toMatchObject([{
      tempId: event.startTimePointTempId, type: 'event_start', rawText: '后天15点',
      normalizedValue: '2026-03-10T15:00:00+08:00',
    }])
    for (const owner of [event, r.timePoints[0]]) {
      expect(r.evidence.some(e => e.quote === quote && owner.evidenceIds.includes(e.id))).toBe(true)
    }
    expect(r.input.selection).toMatchObject({
      eventTempIds: [event.tempId], timePointTempIds: [event.startTimePointTempId], taskTempIds: [],
    })
  })

  it('keeps both interval endpoints and the venue', () => {
    const r = recognize('请在礼堂参加后天15:00-17:00说明会。')
    expect(r.events).toMatchObject([{ title: '参加说明会', location: '礼堂', selected: true }])
    expect(r.timePoints).toMatchObject([
      { tempId: r.events[0].startTimePointTempId, type: 'event_start', normalizedValue: '2026-03-10T15:00:00+08:00' },
      { tempId: r.events[0].endTimePointTempId, type: 'event_end', normalizedValue: '2026-03-10T17:00:00+08:00' },
    ])
    expect(r.input.selection?.timePointTempIds).toEqual(r.timePoints.map(t => t.tempId))
  })

  it.each([
    '入围团队请参加后天15点的说明会', '若入围，请参加后天15点说明会', '可自愿参加后天15点的说明会', '可以参加后天15点说明会',
  ])('does not assume eligibility or opt in for %s', quote => {
    const r = recognize(quote + '。')
    expect(r.events).toMatchObject([{ title: '参加说明会', description: quote, selected: false }])
    expect(r.timePoints).toMatchObject([{ type: 'event_start', rawText: '后天15点', normalizedValue: '2026-03-10T15:00:00+08:00' }])
    expect(r.input.selection).toMatchObject({ eventTempIds: [], timePointTempIds: [] })
  })

  it.each([
    '后天15点可以参加说明会', '后天15点可出席说明会', '可于后天15点参加说明会',
    '后天15点可以在礼堂参加说明会', '同学们可以参加后天15点的说明会',
  ])('does not opt the reader in when permission follows the time or audience in %s', quote => {
    const r = recognize(quote + '。')
    expect(r.events).toMatchObject([{ selected: false, description: quote }])
    expect(r.timePoints).toMatchObject([{ type: 'event_start', rawText: '后天15点' }])
    expect(r.input.selection).toMatchObject({ eventTempIds: [], timePointTempIds: [] })
  })

  it('does not move the registration cutoff to the event', () => {
    const r = recognize('截至今天12点已报名的同学请参加后天15点的说明会。')
    expect(r.events).toMatchObject([{ title: '参加说明会', selected: false }])
    expect(r.timePoints).toMatchObject([{ rawText: '后天15点' }])
    expect(r.input.selection?.eventTempIds).toEqual([])
  })

  it('retains the unresolved weekday without selecting a date', () => {
    const r = recognize('请参加周五15点的说明会。')
    expect(r.events).toMatchObject([{ title: '参加说明会', selected: false }])
    expect(r.timePoints).toMatchObject([{ rawText: '周五15点', normalizedValue: null, needsConfirmation: true }])
  })

  it.each([
    '不参加后天15点的说明会。', '我不能出席后天15点说明会。', '请勿参加后天15点的说明会。', '不愿参加后天15点的说明会。',
    '他将出席后天15点说明会。', '请通知同学参加后天15点的说明会。', '请参加后天15点说明会材料提交。',
    '请问参加后天15点的说明会吗？', '是否出席后天15点说明会？', '你参加后天15点的说明会吗？',
    '老师将出席后天15点的说明会。', '如参加后天15点的说明会，请带学生证。',
    '请参加后天15点的说明会材料提交。', '参加的同学请于后天15点提交说明会材料。',
  ])('does not turn a question, restriction or reference into attendance in %s', content => {
    expect(recognize(content).events).toEqual([])
  })

  it('uses the response deadline only for an RSVP', () => {
    const r = recognize('请于明天17点前确认是否参加后天15点说明会。')
    expect(r.events).toEqual([])
    expect(r.tasks).toMatchObject([{ title: '确认是否参加后天15点说明会', selected: true }])
    expect(r.timePoints).toMatchObject([{ type: 'task_deadline', normalizedValue: '2026-03-09T17:00:00+08:00' }])
  })

  it('does not promote a description or a document subject to a deadline', () => {
    expect(extractLocalTimes('有3点说明和2点要求。', new Date('2026-03-08T00:00Z'), 'Asia/Shanghai')).toEqual([])
    const r = recognize('请上传后天15点说明会的签到表。')
    expect(r.events).toEqual([])
    expect(r.tasks).toMatchObject([{ title: '上传后天15点说明会的签到表' }])
    expect(r.timePoints).toEqual([])
  })
})
