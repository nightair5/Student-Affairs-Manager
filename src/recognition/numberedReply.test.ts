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

const question = '后天15点的说明会能参加吗？请明天18点前回复'
const title = '回复是否能参加后天15点的说明会'

describe('the question and response keep their original list scope', () => {
  for (const prefix of ['1. ', '2、', '（3）', '４．', '①', '一、', '• ']) {
    it('keeps the marker in the quote only for ' + prefix, () => {
      const quote = prefix + question
      const g = read(quote + '。')
      expect(g.tasks).toMatchObject([{ title, description: quote, selected: true }])
      expect(g.events).toEqual([])
      expect(g.timePoints).toMatchObject([{ ...due, relatedTaskTempIds: [g.tasks[0].tempId] }])
      expect(g.evidence.some(e => e.quote === quote && g.timePoints[0].evidenceIds.includes(e.id))).toBe(true)
    })
  }

  for (const head of ['指导教师：', '教师：', '一、组委会：']) {
    for (const prefix of ['1. ', '']) it('does not assign ' + head + prefix + 'to the reader', () => {
      const g = read(head + '\n' + prefix + question + '。')
      expect(g.tasks).toEqual([])
      expect(g.events).toEqual([])
      expect(g.timePoints).toEqual([])
    })
  }

  for (const prefix of ['1. ', '']) it('keeps the role heading as distinct evidence for ' + prefix, () => {
    const quote = prefix + question
    const g = read('入围团队：\n' + quote + '。')
    expect(g.tasks).toMatchObject([{ title, description: quote, selected: false }])
    const quotes = g.evidence.filter(e => g.tasks[0].evidenceIds.includes(e.id)).map(e => e.quote)
    expect(quotes).toContain(quote)
    expect(quotes).toContain('入围团队：')
    expect(g.timePoints).toMatchObject([due])
    expect(g.events).toEqual([])
  })

  it('distinguishes teacher, restricted and student lists and their own clocks', () => {
    const g = read([
      '指导教师：', '1. 后天15点的培训是否参加，请明天16点前回复。',
      '入围团队：', '1. ' + question + '。', '2、能不能参加后天17点的讲座，请明天19点前回复。',
      '全体同学：', '1. 后天15点的答辩请明天20点前确认是否参加。',
    ].join('\n'))
    expect(g.tasks).toMatchObject([
      { title, selected: false }, { title: '回复能不能参加后天17点的讲座', selected: false },
      { title: '确认是否参加后天15点的答辩', selected: true },
    ])
    expect(g.timePoints.map(t => [t.rawText, t.relatedTaskTempIds])).toEqual(
      ['明天18点前', '明天19点前', '明天20点前'].map((raw, i) => [raw, [g.tasks[i].tempId]]))
    expect(g.events).toEqual([])
    expect(g.materials).toEqual([])
    expect(g.evidence.some(e => /培训/u.test(e.quote))).toBe(false)
  })

  for (const line of ['全体同学' + question, question.replace('请明天', '全体同学请明天')]) {
    it('honors an explicit student addressee in ' + line, () => {
      const g = read('教师：\n1. ' + line + '。')
      expect(g.tasks).toMatchObject([{ title, selected: true }])
      expect(g.events).toEqual([])
      expect(g.timePoints).toMatchObject([due])
    })
  }

  it('honors a student role immediately before the activity time', () => {
    const g = read('教师：\n1. 学生' + question + '。')
    expect(g.tasks).toMatchObject([{ title, selected: true }])
    expect(g.events).toEqual([])
    expect(g.timePoints).toMatchObject([due])
  })

  it('does not turn a question addressed to teachers into student work', () => {
    const g = read('全体同学：\n1. 指导教师' + question + '。')
    expect(g.tasks).toEqual([])
    expect(g.events).toEqual([])
    expect(g.timePoints).toEqual([])
  })

  it('lets the explicit addressee of a response supersede the question audience', () => {
    const g = read('1. 入围同学后天15点的说明会能参加吗？全体同学请明天18点前回复。')
    expect(g.tasks).toMatchObject([{ title, selected: true }])
    expect(g.events).toEqual([])
    expect(g.timePoints).toMatchObject([due])
  })

  it('does not promote a restricted reply under a general heading', () => {
    const g = read('所有学生：\n1. 后天15点的说明会能参加吗？入围同学请明天18点前回复。')
    expect(g.tasks).toMatchObject([{ title, selected: false }])
    expect(g.events).toEqual([])
    expect(g.timePoints).toMatchObject([due])
  })

  it('does not assign a reply requested from teachers to all students', () => {
    const g = read('所有学生：\n1. 后天15点的说明会能参加吗？请指导教师明天18点前回复。')
    expect(g.tasks).toEqual([])
    expect(g.events).toEqual([])
    expect(g.timePoints).toEqual([])
  })

  for (const text of [
    '1. 请指导教师明天18点前回复是否参加后天15点的讲座。',
    '1. 后天15点的讲座请指导教师明天18点前回复是否参加。',
    '1. 后天15点的说明会能参加吗？请指导教师明天18点前回复是否参加。',
  ]) it('keeps an explicit staff recipient out of the student list in ' + text, () => {
    const g = read(text)
    expect(g.tasks).toEqual([])
    expect(g.events).toEqual([])
    expect(g.timePoints).toEqual([])
  })

  for (const audience of ['全体同学', '入围同学']) {
    it('keeps the explicit students addressed by the instructor for ' + audience, () => {
      const g = read('1. 后天15点的说明会能参加吗？指导教师通知' + audience + '明天18点前回复。')
      expect(g.tasks).toMatchObject([{ title, selected: audience === '全体同学' }])
      expect(g.events).toEqual([])
      expect(g.timePoints).toMatchObject([due])
    })
  }

  it('does not supply a date for a bare clock in the answer', () => {
    const g = read('1. 后天15点的说明会能参加吗？请18点前回复。')
    expect(g.tasks).toMatchObject([{ title }])
    expect(g.events).toEqual([])
    expect(g.timePoints).toMatchObject([{ rawText: '18点前', normalizedValue: null, selected: false }])
  })

  it('never promotes an activity time when the answer has no deadline', () => {
    const g = read('1. 后天15点的说明会能参加吗？请回复。')
    expect(g.tasks).toMatchObject([{ title, timePointTempIds: [] }])
    expect(g.events).toEqual([])
    expect(g.timePoints).toEqual([])
  })

  for (const prefix of ['', '1. ']) it('retains decimal dates in the topic after ' + prefix, () => {
    const g = read(prefix + '3.14 15点的说明会能参加吗？请明天18点前回复。')
    expect(g.tasks).toMatchObject([{ title: '回复是否能参加3.14 15点的说明会' }])
    expect(g.events).toEqual([])
    expect(g.timePoints).toMatchObject([due])
  })

  it('preserves the actual restriction for a following duty', () => {
    const g = read('1. 后天15点的说明会能参加吗？入围同学请于明天18点前回复，另于后天16点参加答辩。')
    expect(g.tasks).toMatchObject([{ title, selected: false }])
    expect(g.events).toMatchObject([{ title: '参加答辩', selected: false }])
    const quotes = g.evidence.filter(e => g.events[0].evidenceIds.includes(e.id)).map(e => e.quote)
    expect(quotes).toContain('入围同学')
    expect(quotes.some(q => q.includes('说明会'))).toBe(false)
    expect(g.timePoints).toMatchObject([due, { rawText: '后天16点', type: 'event_start' }])
  })

  it('does not carry a question over to the next numbered item', () => {
    const g = read('入围团队：\n1. 后天15点的说明会能参加吗？\n2. 请明天18点前回复参赛意向。')
    expect(g.tasks).toMatchObject([{ title: '回复参赛意向', selected: false, description: '2. 请明天18点前回复参赛意向' }])
    expect(g.events).toEqual([])
    expect(g.timePoints).toMatchObject([due])
  })

  it('keeps the separate defense instruction in the student list', () => {
    const g = read('学生：\n（1）' + question + '。\n（2）后天17点参加答辩。')
    expect(g.tasks).toMatchObject([{ title, selected: true }])
    expect(g.events).toMatchObject([{ title: '参加答辩', selected: true }])
    expect(g.timePoints).toMatchObject([due, { rawText: '后天17点', type: 'event_start' }])
  })
})
