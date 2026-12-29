import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { validateRecognitionQuality } from './qualityValidator'
import { reviewSelection, reviewTaskTimePoints, tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function recognize(content: string, timezone = 'Asia/Shanghai') {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知', timezone, projects: [],
    referenceTime: new Date('2026-03-08T00:00:00Z'),
  })
  expect(isRecognitionResult(result)).toBe(true)
  const report = validateRecognitionQuality(result, content)
  expect(report.valid).toBe(true)
  for (const entry of result.evidence) expect(content).toContain(entry.quote)
  return { result, tasks: tasksOf(result), issues: report.issues }
}

describe('external dates awaiting confirmation', () => {
  it.each([
    '导师说近期会复核选题说明，具体哪天等群里通知；现在先把选题说明准备好。',
    '选题说明先准备，导师复核安排在近期，日期尚未确定。',
    '请预先准备选题说明。导师复核拟于近期开展，具体日期另行通知。',
    '先弄好选题说明哈，导师近期会复核，哪天到时群里说。',
    '请准备调研提纲，指导老师近日会审阅调研提纲。',
  ])('keeps the review separate from the preparation deadline in %s', content => {
    const { result, tasks, issues } = recognize(content)
    expect(issues).toEqual([])
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({ selected: true, timePointTempIds: [], dependencyTempIds: [] })
    expect(result.events).toHaveLength(1)
    const [event] = result.events
    expect(event.title).toMatch(/导师复核|指导老师审阅/u)
    expect(event.selected).toBe(false)
    expect(result.timePoints).toMatchObject([{
      tempId: event.startTimePointTempId, type: 'event_start', precision: 'vague',
      isAllDay: false, normalizedValue: null, needsConfirmation: true, selected: false,
      relatedTaskTempIds: [], evidenceIds: event.evidenceIds,
    }])
    expect(result.evidence.find(e => event.evidenceIds.includes(e.id))?.quote).toBe(event.description)
    expect(result.ambiguities.some(a => a.evidenceIds.includes(event.evidenceIds[0]))).toBe(true)
    expect(reviewSelection(result, [])).toMatchObject({ eventTempIds: [], timePointTempIds: [] })
    expect(result.quality.needsHumanReview).toBe(true)
  })

  it.each([
    ['若入选，结果发布后的36小时内回复是否参加，结果发布时间尚未确定。', '36'],
    ['结果发布日期未知；入选者须在发布后72小时内回复参加意向。', '72'],
    ['审核结果公布日期待定，公布后24小时内回复是否参加。', '24'],
  ])('explains which clock starts the reply window for %s', (content, hours) => {
    const { result } = recognize(content)
    const release = result.ambiguities.find(a => /^结果(?:公布|发布)时间$/u.test(a.field))
    const reply = result.ambiguities.find(a => a.field === '回复截止时间')
    expect(release?.message).toContain('尚未确定')
    expect(reply?.message).toContain('后' + hours + '小时内')
    expect(reply?.evidenceIds).toHaveLength(2)
    expect(result.timePoints.every(p => p.normalizedValue === null)).toBe(true)
  })

  it.each([
    '入选结果发布后的48小时内回复是否参加，结果发布日期目前未知。',
    '结果发布日期目前未知；若入选，须在发布后48小时内回复参加意向。',
    '申请人如获入选，应自结果发布之时起48小时内回复是否参加；发布时间尚未确定。',
    '结果啥时候发还不知道，入选的话记得在发布后48小时内回复去不去。',
    '审核结果公布时间待定，公布后24小时内回复是否接受。',
  ])('links the unknown announcement without replacing the relative deadline in %s', content => {
    const { result, tasks, issues } = recognize(content, 'America/New_York')
    expect(issues).toEqual([])
    expect(tasks).toHaveLength(1)
    expect(result.events).toEqual([])
    expect(tasks[0]).toMatchObject({ actionVerb: '回复', dependencyTempIds: [] })
    const points = reviewTaskTimePoints(result, tasks[0].tempId)
    expect(points.map(t => [t.type, t.precision])).toEqual([
      ['task_deadline', 'relative'], ['result_announcement', 'vague'],
    ])
    expect(tasks[0].timePointTempIds).toEqual(points.map(t => t.tempId))
    expect(points[0].rawText).toMatch(/(?:24|48)小时内/u)
    expect(points[0].evidenceIds).toContain(points[1].evidenceIds[0])
    for (const point of points) {
      expect(point).toMatchObject({
        selected: false, needsConfirmation: true, normalizedValue: null, isAllDay: false,
        timezone: 'America/New_York', relatedTaskTempIds: [tasks[0].tempId],
      })
      expect(content).toContain(point.rawText)
      expect(result.ambiguities.some(a => a.evidenceIds.includes(point.evidenceIds[0]))).toBe(true)
    }
    if (/若入选|入选的话/u.test(content)) expect(tasks[0].selected).toBe(false)
  })

  it.each([
    '学院将在会后统一审核。请准备选题说明。',
    '学院近期将统一审核选题说明，准备选题说明。',
    '导师近期复核选题说明，无需学生操作。',
    '导师近期复核实习申请，请先准备选题说明。',
    '导师近期复核选题说明。\n请准备选题说明。',
    '导师要求学生近期复核选题说明，请先准备选题说明。',
    '请准备选题说明，导师近期复核，无需学生关注。',
    '请准备活动海报。扫描版交给班长。导师近期复核。',
    '请准备选题说明。导师近期复核，日期改为5月1日。',
    '导师近期复核选题说明，导师近期复核选题说明，请准备选题说明。',
    '请先准备选题说明，导师复核已取消，具体日期另行通知。',
    '结果发布日期目前未知，仅供知悉。',
    '结果发布日期目前未知，收到后48小时内回复是否参加。',
    '报告发布时间未知，发布后48小时内回复是否参加。',
    '结果发布时间未知，海报发布后48小时内回复是否参加。',
    '新闻发布时间未知，录取结果发布后48小时内回复是否参加。',
    '结果发布时间未知，现改为5月1日公布，发布后48小时内回复是否参加。',
    '结果发布时间未知，另有资料需要更新。请在海报发布后48小时内回复是否参加。',
    '结果公布时间未知，申请名单公布时间也未知，公布后24小时内回复是否参加。',
    '结果发布时间未知，发布后48小时内回复是否参加；发布后24小时内回复入住宿舍意愿。',
    '结果发布日期目前未知。\n请在发布后48小时内回复意向。',
    '结果发布后48小时内回复意向，没有要求等待其他通知。',
    '名单公布时间待定，答辩结束后24小时内回复意向。',
  ])('does not turn unrelated background or a different trigger into a date in %s', content => {
    const { result } = recognize(content)
    expect(result.events).toEqual([])
    expect(result.timePoints.some(t => t.type === 'result_announcement')).toBe(false)
  })
})
