import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { isRecognitionResult } from './schema'
import { validateRecognitionQuality } from './qualityValidator'

function intervalResult(content: string, timezone = 'Asia/Shanghai') {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知', timezone, projects: [],
    referenceTime: new Date('2026-03-08T00:00:00Z'),
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(validateRecognitionQuality(result, content).valid).toBe(true)
  for (const entry of result.evidence) expect(content).toContain(entry.quote)
  return result
}

describe('event time ranges and their source spans', () => {
  it.each(['到', '至', '-', '—', '～', ' 到 '])('keeps both ends and removes only the range separator %s', join => {
    const quote = '请于4月8日17点' + join + '19点参加答辩'
    const result = intervalResult(quote + '。')
    expect(result.events).toHaveLength(1)
    const [event] = result.events
    expect(event).toMatchObject({ title: '参加答辩', selected: true, location: null, description: quote })
    expect(result.timePoints).toMatchObject([
      { tempId: event.startTimePointTempId, type: 'event_start', rawText: '4月8日17点', normalizedValue: '2026-04-08T17:00:00+08:00' },
      { tempId: event.endTimePointTempId, type: 'event_end', rawText: '19点', normalizedValue: '2026-04-08T19:00:00+08:00' },
    ])
    expect(result.timePoints.every(point => point.selected && !point.needsConfirmation)).toBe(true)
    expect(result.evidence.find(entry => event.evidenceIds.includes(entry.id))?.quote).toBe(quote)
  })

  it.each(['到', '至', '—'])('keeps the separator %s out of a standalone event name', join => {
    expect(intervalResult('4月8日17点' + join + '19点答辩。').events).toMatchObject([{ title: '答辩', location: null }])
  })

  it.each(['在', '到'])('keeps a genuine venue preposition %s outside the interval', preposition => {
    const result = intervalResult('请于4月8日17点到19点' + preposition + '文科楼参加答辩。')
    expect(result.events).toMatchObject([{ title: '参加答辩', location: '文科楼' }])
    expect(result.timePoints.map(point => point.type)).toEqual(['event_start', 'event_end'])
  })

  it.each(['23点到次日1点', '23:00到01:00', '晚上十一点至凌晨一点'])('resolves %s across New Year in the notice timezone', span => {
    const result = intervalResult('请于12月31日' + span + '参加交流会。', 'America/New_York')
    expect(result.events).toMatchObject([{ title: '参加交流会', selected: true }])
    expect(result.timePoints.map(t => t.normalizedValue)).toEqual([
      '2026-12-31T23:00:00-05:00', '2027-01-01T01:00:00-05:00',
    ])
  })

  it('keeps a missing end open and does not read a building number as an end', () => {
    for (const place of ['', '到19号楼']) {
      const result = intervalResult('请于4月8日17点' + place + '参加答辩。')
      expect(result.events).toMatchObject([{ endTimePointTempId: null, location: place ? '19号楼' : null }])
      expect(result.timePoints).toMatchObject([{ type: 'event_start', normalizedValue: '2026-04-08T17:00:00+08:00' }])
    }
  })

  it('does not silently activate a range with a broken end or a missing date', () => {
    for (const span of ['4月8日17点到25点', '17点到19点']) {
      const result = intervalResult('请于' + span + '参加答辩。')
      expect(result.events).toMatchObject([{ selected: false }])
      expect(result.timePoints[1]).toMatchObject({
        type: 'event_end', normalizedValue: null, selected: false, needsConfirmation: true,
      })
    }
  })

  it('distinguishes a revision, a task window, and alternatives from event durations', () => {
    const revised = intervalResult('答辩由4月8日17点改至19点。')
    expect(revised.timePoints).toMatchObject([{ type: 'event_start', normalizedValue: '2026-04-08T19:00:00+08:00' }])
    const task = intervalResult('请于4月8日17点到19点提交报告。')
    expect(task.events).toEqual([])
    expect(task.timePoints).toMatchObject([{ type: 'submission_deadline', rawText: '19点' }])
    const alternatives = intervalResult('请于4月8日17点或19点参加答辩。')
    expect(alternatives.events).toMatchObject([{ selected: false, endTimePointTempId: null }])
    expect(alternatives.timePoints.every(point => point.needsConfirmation)).toBe(true)
  })

  it.each(['4月8日17点到19点，参加答辩', '请于4月8日17点至19点, 参加答辩'])('binds a directly adjacent range in %s', quote => {
    const result = intervalResult(quote + '。')
    expect(result.events).toMatchObject([{ selected: true, description: quote }])
    expect(result.timePoints.map(t => t.type)).toEqual(['event_start', 'event_end'])
  })

  it.each(['。', '；', '\n', '，地点待定，'])('does not carry a range across %s', separator => {
    const result = intervalResult('4月8日17点到19点' + separator + '参加答辩。')
    expect(result.events).toMatchObject([{ selected: false, endTimePointTempId: null }])
    expect(result.timePoints).toEqual([])
  })

  it('does not replace the explicit date of a following event with an earlier interval', () => {
    const result = intervalResult('4月8日17点到19点，4月9日10点参加答辩。')
    expect(result.timePoints).toMatchObject([{ type: 'event_start', normalizedValue: '2026-04-09T10:00:00+08:00' }])
    expect(result.events).toMatchObject([{ endTimePointTempId: null, description: '4月9日10点参加答辩' }])
  })
})
