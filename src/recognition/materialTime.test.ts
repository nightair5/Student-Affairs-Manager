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

describe('dates inside material names', () => {
  it.each([
    ['确认', '参加后天15点的说明会的名单'],
    ['确认', '参加后天15点说明会的名单'],
    ['确认', '出席后天15点的说明会人员名单'],
    ['核对', '后天15点的说明会参会名单'],
    ['提交', '4月8日的会议记录'],
    ['提交', '4月8日会议记录'],
    ['提交', '4月8日的报名表'],
    ['上传', '4月8日15点的答辩签到表'],
    ['上传', '后天15点至17点的会议记录'],
    ['提交', '4月8日至4月9日的会议记录'],
  ])('keeps the document date verbatim in %s%s', (verb, name) => {
    const quote = '请' + verb + name
    const r = recognize(quote + '。')
    expect(r.tasks).toMatchObject([{ title: verb + name, description: quote, timePointTempIds: [] }])
    expect(r.materials).toMatchObject([{ name, relatedTaskTempIds: [r.tasks[0].tempId], selected: true }])
    expect(r.events).toEqual([])
    expect(r.timePoints).toEqual([])
    for (const owner of [r.tasks[0], r.materials[0]]) {
      expect(r.evidence.some(e => e.quote === quote && owner.evidenceIds.includes(e.id))).toBe(true)
    }
    expect(r.input.selection).toMatchObject({
      taskTempIds: [r.tasks[0].tempId], materialTempIds: [r.materials[0].tempId], timePointTempIds: [],
    })
  })

  it.each([
    ['请于明天17点前提交后天15点的答辩签到表', '后天15点的答辩签到表'],
    ['请于明天17点前提交后天15点答辩签到表', '后天15点答辩签到表'],
    ['请于明天17点前提交4月8日15点的答辩签到表', '4月8日15点的答辩签到表'],
    ['请提交4月8日的会议记录，明天17点前完成', '4月8日的会议记录'],
    ['请提交4月8日会议记录，截止时间为明天17点', '4月8日会议记录'],
  ])('binds only the independent submission time in %s', (quote, name) => {
    const r = recognize(quote + '。')
    expect(r.tasks).toMatchObject([{ title: '提交' + name, description: quote, selected: true }])
    expect(r.materials).toMatchObject([{ name }])
    expect(r.timePoints).toMatchObject([{
      type: 'submission_deadline', normalizedValue: '2026-03-09T17:00:00+08:00',
      relatedTaskTempIds: [r.tasks[0].tempId],
    }])
    expect(r.input.selection?.timePointTempIds).toEqual([r.timePoints[0].tempId])
  })

  it('keeps an independent confirmation deadline after a named list', () => {
    const r = recognize('请确认出席后天15点说明会的名单，截止时间为明天17点。')
    expect(r.materials).toMatchObject([{ name: '出席后天15点说明会的名单' }])
    expect(r.timePoints).toMatchObject([{ type: 'task_deadline', rawText: '明天17点' }])
    expect(r.input.selection?.timePointTempIds).toEqual([r.timePoints[0].tempId])
  })

  it.each([
    '请提交4月8日15点答辩或准备报告', '请提交4月8日15点说明会',
    '请于4月8日15点前提交会议记录', '4月8日15点提交答辩签到表', '请提交4月8日15点报告',
    '请提交4月8日15点前完成的会议记录', '请参加4月8日15点的说明会', '请于4月8日15点前确认参加人员名单',
  ])('keeps a deadline, an event or an ambiguous bare time in %s', quote => {
    const times = extractLocalTimes(quote, new Date('2026-03-08T00:00Z'), 'Asia/Shanghai')
    expect(times).toMatchObject([{ rawText: '4月8日15点', normalizedValue: '2026-04-08T15:00:00+08:00' }])
  })

  it.each(['、', '和', '及'])('keeps individual titles across the document separator %s', join => {
    const names = ['4月8日的会议记录', '4月9日的签到表']
    const r = recognize('请于明天17点前提交' + names.join(join) + '。')
    expect(r.tasks).toMatchObject([{ title: '提交' + names.join(join) }])
    expect(r.materials.map(m => m.name)).toEqual(names)
    expect(r.timePoints).toMatchObject([{ rawText: '明天17点前', type: 'submission_deadline' }])
    expect(r.input.selection?.materialTempIds).toEqual(r.materials.map(m => m.tempId))
  })

  it.each([
    ['或', ''], ['或者', ''], ['或', '（二选一）'], ['、', '（任选其一）'],
  ])('keeps dates inside each alternative with %s and %s', (separator, suffix) => {
    const names = ['4月8日的会议记录', '4月9日的答辩签到表']
    const r = recognize('请于明天17点前提交' + names.join(separator) + suffix + '。')
    expect(r.timePoints).toMatchObject([{ rawText: '明天17点前', type: 'submission_deadline' }])
    expect(r.tasks).toHaveLength(1)
    expect(r.materials.map(m => m.name)).toEqual(names)
    expect(r.materials.every(m => !m.selected)).toBe(true)
    expect(r.input.error).toContain('选一项')
  })

  it('preserves a real deadline on the far side of an alternative', () => {
    const times = extractLocalTimes('请提交4月8日的会议记录或4月9日17点前上传签到表', new Date('2026-03-08T08:00:00+08:00'), 'Asia/Shanghai')
    expect(times.map(t => t.rawText)).toEqual(['4月9日17点'])
  })

  it('distinguishes a fronted record from a separate hand-in date', () => {
    const r = recognize('4月8日的会议记录请于4月12日17点前提交。')
    expect(r.tasks).toMatchObject([{ title: '提交4月8日的会议记录' }])
    expect(r.materials).toMatchObject([{ name: '4月8日的会议记录' }])
    expect(r.timePoints).toMatchObject([{ type: 'submission_deadline', rawText: '4月12日17点前' }])
  })

  it('does not swallow an independent action after a document', () => {
    const r = recognize('请确认参加4月8日答辩的名单，4月12日之前提交报告。')
    expect(r.tasks).toMatchObject([{ title: '确认参加4月8日答辩的名单' }, { title: '提交报告' }])
    expect(r.timePoints).toMatchObject([{ type: 'submission_deadline', rawText: '4月12日之前', relatedTaskTempIds: [r.tasks[1].tempId] }])
  })

  it('does not lend the meeting date to a later clock or action', () => {
    const r = recognize('请提交4月8日的会议记录。请于17点前上传论文。')
    expect(r.tasks).toMatchObject([{ title: '提交4月8日的会议记录', timePointTempIds: [] }, { title: '上传论文' }])
    expect(r.timePoints).toMatchObject([{
      type: 'submission_deadline', normalizedValue: null, needsConfirmation: true, relatedTaskTempIds: [r.tasks[1].tempId],
    }])
  })
})
