import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { validateRecognitionQuality } from './qualityValidator'
import { isRecognitionResult } from './schema'
import { reviewTaskTimePoints, tasksOf } from './reviewSelection'

function unclear(content: string, zone = 'Asia/Shanghai') {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知', timezone: zone,
    referenceTime: new Date('2026-08-03T08:00:00Z'), projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  const report = validateRecognitionQuality(result, content)
  expect(report.valid).toBe(true)
  expect(report.issues.some(issue => issue.code === 'MISSING_TIME_AMBIGUITY')).toBe(false)
  for (const reference of result.evidence) expect(content).toContain(reference.quote)
  return result
}

describe('evidence for incomplete schedules', () => {
  it.each(['Asia/Shanghai', 'America/New_York'])('keeps three clocks under a day without a month in %s', zone => {
    const result = unclear('14号一天三步：8:40拿审批单，11:30前找导师签字，17:20前传扫描版。', zone)
    expect(tasksOf(result)).toHaveLength(3)
    expect(result.timePoints.map(point => point.rawText)).toEqual(['8:40', '11:30前', '17:20前'])
    for (const task of tasksOf(result)) {
      const points = reviewTaskTimePoints(result, task.tempId)
      expect(points).toMatchObject([{ normalizedValue: null, needsConfirmation: true, selected: false }])
      expect(result.evidence.some(ref => points[0].evidenceIds.includes(ref.id) && ref.quote.startsWith('14号'))).toBe(true)
    }
    expect(result.ambiguities.filter(a => a.message.includes('月份'))).toHaveLength(1)
    expect(result.quality.needsHumanReview).toBe(true)
  })

  it.each(['10月14日一天三步：', '10 月 14 号日程：', '10月14日：'])('recognizes a fully dated schedule header %s without duplicate deadlines', header => {
    const result = unclear(header + '8:40领取审批单，11:30前找导师签字，17:20前上传扫描版。')
    expect(result.timePoints.map(t => t.normalizedValue)).toEqual([
      '2026-10-14T08:40:00+08:00', '2026-10-14T11:30:00+08:00', '2026-10-14T17:20:00+08:00',
    ])
    expect(result.timePoints.every(t => !t.needsConfirmation && t.selected)).toBe(true)
  })

  it('stops sharing a header across paragraphs or a new explicit date', () => {
    for (const next of ['。\n11:30前提交表格', '，10月15日11:30前提交表格']) {
      const result = unclear('14号安排：8:40领取审批单' + next + '。')
      expect(result.timePoints).toHaveLength(2)
      const second = result.timePoints[1]
      expect(result.evidence.some(e => second.evidenceIds.includes(e.id) && e.quote.includes('14号'))).toBe(false)
      expect(second.normalizedValue).toBe(next.includes('10月') ? '2026-10-15T11:30:00+08:00' : null)
    }
  })

  it('preserves both endpoints when a heading introduces an interval', () => {
    const result = unclear('10月14日日程：8:40至9:30参加面试，11:30前提交表格。')
    expect(result.timePoints.map(t => [t.type, t.normalizedValue])).toEqual([
      ['event_start', '2026-10-14T08:40:00+08:00'],
      ['event_end', '2026-10-14T09:30:00+08:00'],
      ['submission_deadline', '2026-10-14T11:30:00+08:00'],
    ])
  })

  it('does not reclassify invalid dates or genuine alternatives as a missing month', () => {
    for (const header of ['32号安排：', '2月30日日程：', '10月14日或10月15日：']) {
      const result = unclear(header + '8:40领取审批单。')
      expect(result.ambiguities.some(a => a.field === '日程月份')).toBe(false)
      expect(result.timePoints.every(t => !t.selected && t.needsConfirmation)).toBe(true)
    }
  })

  it('keeps two real candidate dates separate, without treating a building number as a date', () => {
    const options = unclear('10月14日或10月15日8:40提交报告。')
    expect(options.timePoints).toHaveLength(2)
    expect(options.timePoints.every(t => t.needsConfirmation)).toBe(true)
    expect(unclear('14号楼8:40参加答辩。').timePoints).toMatchObject([{ rawText: '8:40', normalizedValue: null }])
  })

  it.each(['教室另行通知', '地点待通知', '地点另行通知', '教室后面说', '具体地点待定'])('keeps %s as a venue note, never a second time', note => {
    const quote = '10月16日上午进行成果交流，' + note
    const result = unclear(quote + '。')
    expect(result.events).toMatchObject([{ location: null, selected: false, description: quote }])
    expect(result.timePoints).toMatchObject([{
      type: 'event_start', rawText: '10月16日上午', normalizedValue: null,
      precision: 'vague', selected: false, needsConfirmation: true,
    }])
    const location = result.ambiguities.find(a => a.field.includes('地点'))
    expect(location).toBeDefined()
    expect(result.evidence.some(e => location?.evidenceIds.includes(e.id) && e.quote.includes(note))).toBe(true)
    expect(result.ambiguities.some(a => a.message.includes('具体时刻'))).toBe(true)
  })

  it('retains the stated clock when only the location is pending', () => {
    const result = unclear('10月16日9:30参加面试，地点另行通知。')
    expect(result.timePoints).toMatchObject([{ normalizedValue: '2026-10-16T09:30:00+08:00', needsConfirmation: false }])
    expect(result.ambiguities.map(a => a.field)).toEqual(['活动地点'])
    expect(result.quality.needsHumanReview).toBe(true)
  })

  it.each(['。', '\n', '，请先提交方案，'])('does not attach a venue across %s', separator => {
    const result = unclear('10月16日9:30参加面试' + separator + '地点另行通知。')
    expect(result.events[0].description).not.toContain('另行通知')
    expect(result.ambiguities.some(a => a.field.includes('地点'))).toBe(false)
  })

  it.each([
    '交换项目候选人的线上身份核验窗口将在10月7日19:00关闭，逾期视为放弃。',
    '10月7日19:00后系统不再接受交换项目候选人的线上身份核验。',
    '交换项目候选人须于10月7日19:00前完成线上身份核验，逾期不予受理。',
    '候选人注意，线上身份核验到10月7日19:00就关，过时算放弃。',
  ])('does not ask for a clock that is already stated in %s', text => {
    const result = unclear(text)
    expect(result.timePoints).toMatchObject([{ normalizedValue: '2026-10-07T19:00:00+08:00', needsConfirmation: false }])
    expect(result.ambiguities.some(a => /时间|日期|时刻|地点/u.test(a.field))).toBe(false)
  })
})
