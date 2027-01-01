import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { validateRecognitionQuality } from './qualityValidator'

function parse(content: string, timezone = 'Asia/Shanghai', now = '2026-12-31T12:00:00Z') {
  const result = buildLocalRecognition({
    sourceType: 'text', sourceTitle: '匿名通知', content, timezone,
    referenceTime: new Date(now), projects: [], tasks: [],
  })
  return result
}

describe('day precision for a direct notice with no clock', () => {
  it('binds each named day only to its own explicit instruction, including over New Year', () => {
    const content = '请明天提交报名表，后天参加说明会。'
    const result = parse(content)
    expect(result.timePoints).toMatchObject([
      { rawText: '明天', normalizedValue: '2027-01-01', precision: 'date_only', isAllDay: true,
        needsConfirmation: false, selected: true, relatedTaskTempIds: [result.standaloneTasks[0].tempId] },
      { rawText: '后天', normalizedValue: '2027-01-02', precision: 'date_only', isAllDay: true,
        needsConfirmation: false, selected: true, type: 'event_start' },
    ])
    expect(result.events[0]).toMatchObject({ selected: true, startTimePointTempId: result.timePoints[1].tempId })
    expect(validateRecognitionQuality(result, content).issues.filter(x => x.severity === 'error')).toEqual([])
  })

  it('uses local civil days across midnight and leap day, never a fake 00:00 or 23:59', () => {
    const instant = '2024-02-28T17:00:00Z'
    const text = '今日上交课表。请明日参加说明会。后天上传作品。'
    const days = (zone: string) => parse(text, zone, instant).timePoints.map(t => t.normalizedValue)
    expect(days('Asia/Shanghai')).toEqual(['2024-02-29', '2024-03-01', '2024-03-02'])
    expect(days('America/New_York')).toEqual(['2024-02-28', '2024-02-29', '2024-03-01'])
  })

  it.each([
    '明天或后天参加说明会。', '今天17点不开会，改为明天开会。', '预计明天参加说明会。',
    '明天参加说明会，具体时间另行通知。', '明天参加说明会，活动延期。', '暂定明天开会。',
    '暂定，明天开会。', '明天提交作业，但可能延期。', '日期未定，明天参加讲座。',
    '明天后提交报名表。', '明天上午提交报名表。', '三天后提交报名表。', '周末提交报名表。',
    '请提交明天会议记录。', '明天的讲座取消。', '明天不必提交报名表。',
  ])('does not schedule a proposed, disputed, cancelled or unanchored date in %s', content => {
    expect(parse(content).timePoints.filter(t => t.selected || t.normalizedValue)).toEqual([])
  })

  it('keeps numbered instructions, including an event with a venue', () => {
    const result = parse('1. 请明天提交报名表\n2. 后天在图书馆参加说明会。')
    expect(result.timePoints.map(t => t.normalizedValue)).toEqual(['2027-01-01', '2027-01-02'])
    expect(result.events[0]).toMatchObject({ selected: true, location: '图书馆' })
  })

  it('preserves explicit clocks and does not invent a time for a second instruction', () => {
    const result = parse('明天下午三点前提交报告。后天参加讲座。')
    expect(result.timePoints.map(t => t.normalizedValue)).toEqual(['2027-01-01T15:00:00+08:00', '2027-01-02'])
  })
})
