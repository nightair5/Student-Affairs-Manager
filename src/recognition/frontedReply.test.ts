import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function read(content: string) {
  const g = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '校园通知', projects: [],
    referenceTime: new Date('2026-03-08T10:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(g)).toBe(true)
  expect(g.evidence.every(e => content.includes(e.quote))).toBe(true)
  return { ...g, tasks: tasksOf(g) }
}

const due = { rawText: '明天18点前', normalizedValue: '2026-03-09T18:00:00+08:00', type: 'task_deadline', selected: true }
const start = { rawText: '后天15点', normalizedValue: '2026-03-10T15:00:00+08:00', type: 'event_start' }

describe('fronted activities and attendance questions', () => {
  for (const [quote, verb, topic] of [
    ['后天15点的说明会请于明天18点前确认是否参加', '确认', '后天15点的说明会'],
    ['后天15点的培训请明天18点前回复能不能参加', '回复', '后天15点的培训'],
    ['后天15点至17点的答辩明天18点前请回复能否出席', '回复', '后天15点至17点的答辩'],
    ['请问后天15点的说明会能参加吗？请明天18点前回复', '回复', '后天15点的说明会'],
    ['后天15点的说明会能参加吗？请明天18点前回复', '回复', '后天15点的说明会'],
    ['后天15点的说明会能参加吗？请明天18点前回复是否参加', '回复', '后天15点的说明会'],
    ['请确认是否能参加后天15点的说明会？请明天18点前回复', '回复', '后天15点的说明会'],
    ['后天15点的说明会请确认是否参加，明天18点前回复', '回复', '后天15点的说明会'],
    ['后天15点答辩吗？请明天18点前回复', '回复', '后天15点答辩'],
    ['后天15点的说明会能参加吗？明天18点前请回复能不能参加', '回复', '后天15点的说明会'],
    ['后天15点的说明会可以出席吗? 明天18点前请回复我', '回复', '后天15点的说明会'],
    ['能不能参加后天15点的说明会，请明天18点前回复', '回复', '后天15点的说明会'],
    ['可以参加后天15点的讲座吗？请明天18点前回复', '回复', '后天15点的讲座'],
    ['后天15点答辩能参加吗？请明天18点前确认', '确认', '后天15点答辩'],
    ['后天15点的答辩是否能参加？请明天18点前确认', '确认', '后天15点的答辩'],
  ]) it(quote, () => {
    const g = read(quote + '。')
    expect(g.tasks).toMatchObject([{ actionVerb: verb, description: quote, selected: true }])
    expect(g.tasks[0].actionObject).toContain(topic)
    expect(g.events).toEqual([])
    expect(g.materials).toEqual([])
    expect(g.timePoints).toMatchObject([{ ...due, relatedTaskTempIds: [g.tasks[0].tempId] }])
    expect(g.tasks[0].timePointTempIds).toEqual([g.timePoints[0].tempId])
    expect(g.evidence.some(e => e.quote === quote && g.timePoints[0].evidenceIds.includes(e.id))).toBe(true)
  })

  for (const quote of ['后天15点的说明会请回复是否参加', '后天15点的说明会能参加吗？请回复']) {
    it('does not assume a reply deadline for ' + quote, () => {
      const g = read(quote + '。')
      expect(g.tasks).toMatchObject([{ actionVerb: '回复', description: quote, timePointTempIds: [] }])
      expect(g.events).toEqual([])
      expect(g.timePoints).toEqual([])
    })
  }

  for (const text of [
    '后天15点的说明会能参加吗？', '明天14点的答辩能参加吗？', '后天15点参加答辩吗？', '后天15点答辩吗？', '后天15点有说明会吗？',
    '后天15点的说明会能参加吗？\n请明天18点前回复。', '后天15点的说明会能参加吗？无需回复。',
  ]) it('does not infer an appointment or a separate instruction from ' + text, () => {
    const g = read(text)
    expect(g.tasks).toEqual([])
    expect(g.events).toEqual([])
    expect(g.timePoints).toEqual([])
  })

  for (const [gap, task] of [['', '回复答辩时间'], ['\n\n', '回复参赛意向'], ['', '提交报告']]) {
    it('preserves the independent request ' + task, () => {
      const g = read('后天15点的说明会能参加吗？' + gap + '请明天18点前' + task + '。')
      expect(g.tasks).toMatchObject([{ title: task, description: '请明天18点前' + task, selected: true }])
      expect(g.events).toEqual([])
      expect(g.timePoints).toMatchObject([{ ...due, type: task === '提交报告' ? 'submission_deadline' : 'task_deadline' }])
    })
  }

  it('never applies an unrelated confirmation to the question', () => {
    const g = read('后天15点的说明会能参加吗？明天18点前请确认能否出席答辩。')
    expect(g.tasks).toMatchObject([{ title: '确认能否出席答辩', description: '明天18点前请确认能否出席答辩' }])
    expect(g.events).toEqual([])
    expect(g.timePoints).toMatchObject([due])
  })

  it('keeps an explicitly timed confirmation and a different response separate', () => {
    const g = read('后天15点的说明会请明天18点前确认是否参加，今天16点前请回复答辩时间。')
    expect(g.tasks).toMatchObject([{ title: '确认是否参加后天15点的说明会' }, { title: '回复答辩时间' }])
    expect(g.events).toEqual([])
    expect(g.timePoints).toMatchObject([due, { rawText: '今天16点前', type: 'task_deadline' }])
  })

  for (const text of [
    '后天15点的答辩能参加吗？入围同学请于明天18点前回复。',
    '入围同学后天15点的答辩能参加吗？请于明天18点前回复。',
    '入围团队后天15点的答辩请于明天18点前回复是否参加。',
  ]) it('respects the audience of ' + text, () => {
    const g = read(text)
    expect(g.tasks).toMatchObject([{ actionVerb: '回复', selected: false }])
    expect(g.events).toEqual([])
    expect(g.timePoints).toMatchObject([due])
  })

  it('keeps a separate defense instruction after the reply', () => {
    const g = read('后天15点的说明会能参加吗？请明天18点前回复，后天17点参加答辩。')
    expect(g.tasks).toMatchObject([{ actionVerb: '回复' }])
    expect(g.events).toMatchObject([{ title: '参加答辩', selected: true }])
    expect(g.timePoints).toMatchObject([due, { rawText: '后天17点', type: 'event_start' }])
  })

  for (const quote of [
    '后天15点的说明会，能参加吗？请明天18点前回复',
    '后天15点的说明会, 是否参加,请明天18点前回复',
    '后天15点的说明会，能否参加请明天18点前回复',
    '后天15点的说明会能否参加请明天18点前回复',
    '后天15点的说明会能不能参加明天18点前请回复我',
    '1. 后天15点的说明会，能不能参加？请明天18点前回复',
  ]) it('keeps the subject and answer together in ' + quote, () => {
    const g = read(quote + '。')
    expect(g.events).toEqual([])
    expect(g.tasks).toMatchObject([{ actionVerb: '回复', description: quote, selected: true }])
    expect(g.tasks[0].actionObject).toContain('后天15点的说明会')
    expect(g.timePoints).toMatchObject([due])
  })

  for (const question of ['能参加吗？', '是否出席？', '后天15点的说明会，能参加吗？']) {
    it('never assigns a question ' + question, () => {
      const g = read(question)
      expect(g.events).toEqual([])
      expect(g.tasks).toEqual([])
      expect(g.timePoints).toEqual([])
    })
  }

  for (const quote of ['能否参加请明天18点前回复', '能参加吗？请明天18点前回复']) {
    it('allows an explicit answer request with no specific meeting name in ' + quote, () => {
      const g = read(quote + '。')
      expect(g.tasks).toMatchObject([{ actionVerb: '回复', selected: true, description: quote }])
      expect(g.events).toEqual([])
      expect(g.timePoints).toMatchObject([due])
    })
    for (const [prefix, title, selected] of [
      ['后天15点有说明会', '说明会', false],
      ['会议定在后天15点', '会议', false],
      ['请后天15点参加说明会', '参加说明会', true],
    ] as const) it('preserves independent scheduling intent in ' + prefix + '，' + quote, () => {
      const g = read(prefix + '，' + quote + '。')
      expect(g.events).toMatchObject([{ title, selected }])
      expect(g.tasks).toMatchObject([{ actionVerb: '回复', selected: true }])
      expect(g.timePoints).toMatchObject([start, due])
    })
  }

  it('never folds an explicit attendance instruction into a reply', () => {
    const g = read('后天15点请参加答辩，明天18点前回复是否出席。')
    expect(g.events).toMatchObject([{ title: '参加答辩', selected: true }])
    expect(g.tasks).toMatchObject([{ title: '回复是否出席', selected: true }])
    expect(g.timePoints).toMatchObject([start, due])
  })
})
