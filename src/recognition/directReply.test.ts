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
    id: 'attendance', sourceId: 'notice', recognitionResult: result, status: '待确认', createdAt: now, updatedAt: now,
    items: recognitionToLegacySuggestions(result).map(suggestion => ({
      suggestion, id: suggestion.id, status: '待确认', updatedAt: now,
      selected: tasks.find(t => t.tempId === suggestion.id)?.selected,
    })),
  }
  return { ...result, tasks, input: reviewPlanInput(draft, []) }
}

describe('direct attendance replies', () => {
  it.each([
    '确认参加后天15点说明会', '确认参加后天15点的说明会', '回复出席后天15点的班会',
    '回复参加后天15点至17点的线上培训', '确认参加明天的考试', '确认参加后天15点举行的说明会',
  ])('keeps the activity time as part of the reply object in %s', title => {
    const quote = '请' + title
    const r = recognize(quote + '。')
    expect(r.tasks).toMatchObject([{ title, description: quote, selected: true, timePointTempIds: [] }])
    expect(r.evidence.some(e => e.quote === quote && r.tasks[0].evidenceIds.includes(e.id))).toBe(true)
    expect(r.events).toEqual([])
    expect(r.materials).toEqual([])
    expect(r.timePoints).toEqual([])
    expect(r.input.selection).toMatchObject({
      taskTempIds: [r.tasks[0].tempId], eventTempIds: [], materialTempIds: [], timePointTempIds: [],
    })
  })

  it.each([
    ['请', '确认参加后天15点的说明会', true],
    ['请', '回复出席后天15点的班会', true],
    ['入围团队请', '确认出席后天15点的说明会', false],
    ['请', '确认参加说明会', true],
  ] as const)('uses only the reply deadline for %s…%s', (prefix, title, selected) => {
    const quote = prefix + '于明天17点前' + title
    const r = recognize(quote + '。')
    expect(r.tasks).toMatchObject([{ title, description: quote, selected }])
    expect(r.events).toEqual([])
    expect(r.materials).toEqual([])
    expect(r.timePoints).toMatchObject([{
      type: 'task_deadline', rawText: '明天17点前', normalizedValue: '2026-03-09T17:00:00+08:00',
      relatedTaskTempIds: [r.tasks[0].tempId],
    }])
    expect(r.input.selection).toMatchObject({
      taskTempIds: selected ? [r.tasks[0].tempId] : [], timePointTempIds: selected ? [r.timePoints[0].tempId] : [],
    })
  })

  it('does not propose a meeting as a physical material in an undated confirmation', () => {
    const r = recognize('请确认参加说明会。')
    expect(r.tasks).toMatchObject([{ title: '确认参加说明会', selected: true }])
    expect(r.events).toEqual([])
    expect(r.materials).toEqual([])
    expect(r.timePoints).toEqual([])
  })

  it('keeps a genuine document and its deadline', () => {
    const r = recognize('请于明天17点前确认参加人员名单。')
    expect(r.tasks).toMatchObject([{ title: '确认参加人员名单', selected: true }])
    expect(r.materials).toMatchObject([{ name: '参加人员名单' }])
    expect(r.timePoints).toMatchObject([{ type: 'task_deadline', rawText: '明天17点前' }])
  })

  it('does not turn a negated instruction into a reply or an event', () => {
    const r = recognize('请不要回复参加后天15点的说明会。')
    expect([r.tasks, r.events, r.timePoints, r.materials]).toEqual([[], [], [], []])
  })
})
