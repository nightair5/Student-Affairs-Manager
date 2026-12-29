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

describe('times in a question describe what to answer, not when to answer', () => {
  for (const [prefix, request] of [
    ['请明天18点前', '确认是否能参加后天15点的说明会'],
    ['明天18点前请', '确认是否改为后天开会'],
    ['请于明天18点前', '回复能否出席后天15点的培训'],
    ['明天18点前请', '确认后天15点能否参加答辩'],
    ['请于明天18点前', '确认后天15点的会议是否改为周五16点'],
    ['请于明天18点前', '确认是否参加后天15点至17点的说明会'],
    ['请于明天18点前', '确认是否取消后天15点的会议'],
  ]) it(prefix + request, () => {
    const quote = prefix + request
    const g = read(quote + '。')
    expect(g.tasks).toMatchObject([{ title: request, description: quote, selected: true }])
    expect(g.events).toEqual([])
    expect(g.materials).toEqual([])
    expect(g.timePoints).toMatchObject([{ ...due, relatedTaskTempIds: [g.tasks[0].tempId] }])
    expect(g.tasks[0].timePointTempIds).toEqual([g.timePoints[0].tempId])
    expect(g.evidence.some(e => e.quote === quote && g.timePoints[0].evidenceIds.includes(e.id))).toBe(true)
    expect(g.ambiguities.some(a => a.field === '原截止时间')).toBe(false)
  })

  for (const request of ['确认是否能参加后天15点的说明会', '回复后天15点能否参加活动', '确认是否改为后天15点开会']) {
    it('does not infer a reply deadline for ' + request, () => {
      const g = read('请' + request + '。')
      expect(g.tasks).toMatchObject([{ title: request, timePointTempIds: [] }])
      expect(g.events).toEqual([])
      expect(g.timePoints).toEqual([])
    })
  }

  for (const [command, title] of [
    ['回复能不能参加后天15点的说明会', '回复能不能参加后天15点的说明会'],
    ['确认一下可不可以出席后天15点的培训', '确认可不可以出席后天15点的培训'],
    ['回复后天15点的说明会去不去', '回复后天15点的说明会去不去'],
    ['告知能否参加后天15点的班会', '告知能否参加后天15点的班会'],
    ['确认是否需要携带后天15点的会议材料', '确认是否需要携带后天15点的会议材料'],
    ['确认是否需要后天15点前提交报告', '确认是否需要后天15点前提交报告'],
    ['确认是否需要在后天15点前上传照片', '确认是否需要在后天15点前上传照片'],
  ]) {
    it('never promotes an object of a question to a deliverable in ' + command, () => {
      const quote = '请于明天18点前' + command
      const g = read(quote + '。')
      expect(g.tasks).toMatchObject([{ title, description: quote, selected: true }])
      expect(g.timePoints).toMatchObject([due])
      expect(g.events).toEqual([])
      expect(g.materials).toEqual([])
    })
  }

  for (const text of ['请确认一下能不能参加后天15点的活动', '请告知可不可以出席后天15点的说明会']) {
    it('keeps an undated request undated for ' + text, () => {
      const g = read(text + '。')
      expect(g.tasks).toMatchObject([{ description: text, selected: true }])
      expect(g.events).toEqual([])
      expect(g.timePoints).toEqual([])
      expect(g.materials).toEqual([])
    })
  }

  for (const text of ['老师明天18点前告知能否参加后天15点的班会', '无需告知是否参加后天的培训']) {
    it('does not create personal work for ' + text, () => {
      const g = read(text + '。')
      expect(g.tasks).toEqual([])
      expect(g.events).toEqual([])
    })
  }

  it('respects the audience of the request', () => {
    const g = read('入围团队请于明天18点前确认能否参加后天15点的答辩。')
    expect(g.tasks).toMatchObject([{ title: '确认能否参加后天15点的答辩', selected: false }])
    expect(g.timePoints).toMatchObject([due])
    expect(g.events).toEqual([])
  })

  for (const lead of ['如能参加后天15点的培训', '能参加后天15点的培训的同学', '如不能参加后天15点的培训']) {
    it('keeps the conditioned reply separate from ' + lead, () => {
      const quote = lead + '，请于明天18点前回复'
      const g = read(quote + '。')
      expect(g.tasks).toMatchObject([{ actionVerb: '回复', description: quote, selected: false }])
      expect(g.events).toEqual([])
      expect(g.timePoints).toMatchObject([due])
    })
  }

  it('keeps an inline audience separate from the reply deadline', () => {
    const quote = '能参加后天15点的培训的同学请于明天18点前回复'
    const g = read(quote + '。')
    expect(g.tasks).toMatchObject([{ actionVerb: '回复', description: quote, selected: false }])
    expect(g.timePoints).toMatchObject([due])
    expect(g.events).toEqual([])
  })

  for (const prompt of ['后天15点的说明会是否能参加', '请确认是否能参加后天15点的说明会']) {
    it('attaches the deadline to an adjacent reply to ' + prompt, () => {
      const quote = prompt + '，请于明天18点前回复'
      const g = read(quote + '。')
      expect(g.tasks).toMatchObject([{ actionVerb: '回复', description: quote, selected: true }])
      expect(g.timePoints).toMatchObject([due])
      expect(g.events).toEqual([])
      expect(g.materials).toEqual([])
    })
  }

  it('never infers an answer from a question in another paragraph', () => {
    const g = read('请确认是否能参加后天15点的说明会。\n\n请于明天18点前回复参赛意向。')
    expect(g.tasks).toMatchObject([
      { title: '确认是否能参加后天15点的说明会', timePointTempIds: [] }, { title: '回复参赛意向' },
    ])
    expect(g.timePoints).toMatchObject([due])
    expect(g.events).toEqual([])
  })

  it('asks before treating a named activity as mandatory attendance', () => {
    const g = read('后天15点有说明会，请明天18点前回复是否参加。')
    expect(g.tasks).toMatchObject([{ title: '回复是否参加', selected: true }])
    expect(g.events).toMatchObject([{ title: '说明会', selected: false }])
    expect(g.timePoints).toMatchObject([start, due])
  })

  it('keeps a separately required meeting and its own time', () => {
    const g = read('请明天18点前确认名单并于后天15点参加说明会。')
    expect(g.tasks).toMatchObject([{ title: '确认名单', selected: true }])
    expect(g.events).toMatchObject([{ title: '参加说明会', selected: true }])
    expect(g.timePoints).toMatchObject([due, start])
  })

  it('does not waive an explicit attendance request followed by a response', () => {
    const g = read('请后天15点参加说明会，请明天18点前确认能否出席。')
    expect(g.events).toMatchObject([{ title: '参加说明会', selected: true }])
    expect(g.timePoints).toMatchObject([start, due])
  })

  it('keeps a second, explicitly timed action independent', () => {
    const g = read('请于明天18点前确认是否能参加后天15点的说明会，并于后天14点签到。')
    expect(g.events).toEqual([])
    expect(g.tasks.map(t => t.actionVerb)).toEqual(['确认', '完成'])
    expect(g.timePoints.map(t => t.rawText)).toEqual(['明天18点前', '后天14点'])
  })

  it('retains the corrected time of an actual meeting independently of a reply', () => {
    const g = read('今天17点不开会，改为明天17点开会。后天15点前回复是否参加培训。')
    expect(g.events).toMatchObject([{ title: '开会', selected: true }])
    expect(g.timePoints.map(t => t.rawText)).toEqual(['明天17点', '后天15点前'])
  })

  it('does not turn a document title into a question for the next command', () => {
    const g = read('请下载后天15点培训是否出席调查表，明天18点前确认。')
    expect(g.tasks.some(t => t.actionVerb === '下载')).toBe(true)
    expect(g.tasks.some(t => t.actionObject.startsWith('请下载'))).toBe(false)
  })

  it('does not turn a waived conditional reply into an appointment', () => {
    const g = read('如能参加后天15点说明会的同学，明天18点前无需回复。')
    expect(g.tasks).toEqual([])
    expect(g.events).toEqual([])
    expect(g.timePoints).toEqual([])
  })

  it('does not promote a waived reply or the activity it mentions', () => {
    const g = read('无需确认是否参加后天15点的说明会。')
    expect(g.tasks).toEqual([])
    expect(g.events).toEqual([])
    expect(g.timePoints).toEqual([])
  })
})
