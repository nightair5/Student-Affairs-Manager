import { describe, expect, it } from 'vitest'
import { scopeNotice } from './noticeScope'

const reference = new Date('2026-08-01T04:00:00Z')
const times = (text: string, zone = 'Asia/Shanghai') =>
  scopeNotice(text, reference, zone).flatMap(item => item.times)

describe('same-day clocks preceding their explicit calendar date', () => {
  it.each([
    ['Asia/Shanghai', '+08:00'],
    ['America/New_York', '-04:00'],
  ])('binds two earlier explicit clocks in %s without changing evidence', (zone, offset) => {
    const text = '扫描版最晚同日17:20上传，导师签字要在当日11:30前办；审批单10月14日8:40领取。'
    const result = times(text, zone)
    expect(result.map(t => [t.rawText, t.normalizedValue])).toEqual([
      ['同日17:20', '2026-10-14T17:20:00' + offset],
      ['当日11:30前', '2026-10-14T11:30:00' + offset],
      ['10月14日8:40', '2026-10-14T08:40:00' + offset],
    ])
    expect(result.every(t => !t.needsConfirmation && t.precision === 'exact')).toBe(true)
  })

  it('resolves a spaced month and day without assigning nearby bare clocks', () => {
    const text = '9点签到，同日下午三点半提交报告，16:00打印海报；4 月 8 日领取审批单。'
    expect(times(text).map(t => t.normalizedValue)).toEqual([
      null, '2026-04-08T15:30:00+08:00', null, '2026-04-08',
    ])
  })

  it.each([
    '当日9点上传报告。4月8日领取审批单。',
    '同日9点上传报告，\n4月8日领取审批单。',
    '当日9点上传报告，8号领取审批单。',
    '当日9点上传报告，4月31日领取审批单。',
    '当日9点上传报告，4月8日领取审批单；4月9日参加面试。',
    '当日9点上传报告，4月8日领取审批单；次日参加面试。',
    '同日9点上传报告，领取审批单延期至4月8日。',
    '同日9点上传报告，原定4月8日的面试取消。',
    '当日9点上传报告，4月8日的名单仅供参考。',
    '同日9点上传报告，4月8日（周五）领取审批单。',
    '同日9点上传报告，学院将于4月8日审核材料。',
    '结果公布当日9点上传报告，4月8日领取审批单。',
    '当日9点上传报告，4月8日24:00领取审批单。',
    '同日9点上传报告，4月8日晚上12:00领取审批单。',
    '当日9点上传报告，提交时间待定，4月8日领取审批单。',
    '同日提交报告，4月8日领取审批单。',
    '当日上午上传报告，4月8日领取审批单。',
    '同日25:00提交报告，4月8日领取审批单。',
    '17:20提交报告，4月8日领取审批单。',
  ])('keeps ambiguous or unrelated clocks unresolved in %s', text => {
    expect(times(text)[0]).toMatchObject({ normalizedValue: null, needsConfirmation: true })
  })

  it('preserves a valid 00:00 calendar anchor and original source offsets', () => {
    const text = '安排另见通知。\n当日9点上传报告，4月8日00:00领取审批单。'
    expect(times(text).map(t => t.normalizedValue)).toEqual([
      '2026-04-08T09:00:00+08:00', '2026-04-08T00:00:00+08:00',
    ])
  })

  it('respects missing civil times at a daylight saving transition', () => {
    expect(times('当日2:30上传报告，3月8日领取审批单。', 'America/New_York')[0])
      .toMatchObject({ normalizedValue: null, needsConfirmation: true })
  })

  it('does not use a previous paragraph as an anchor or override an existing earlier date', () => {
    expect(times('4月7日领取审批单。\n同日9点上传报告。')[1].normalizedValue).toBeNull()
    expect(times('4月7日领取审批单。同日9点上传报告；4月8日领取证书。')[1].normalizedValue)
      .toBe('2026-04-07T09:00:00+08:00')
    expect(times('4月7日领取审批单。\n同日9点上传报告，4月8日参加面试。')[1].normalizedValue)
      .toBe('2026-04-08T09:00:00+08:00')
    expect(times('4月7日领取审批单。\n次日9点上传报告。')[1].normalizedValue)
      .toBe('2026-04-08T09:00:00+08:00')
    expect(times('4月7日领取审批单，次日9点上传报告。')[1].normalizedValue)
      .toBe('2026-04-08T09:00:00+08:00')
  })
})
