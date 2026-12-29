import { describe, expect, it } from 'vitest'
import { extractLocalTimes } from './localTime'

// Sunday in UTC, Monday in Shanghai.
const reference = new Date('2026-03-01T22:00:00Z')
const local = (text: string, inheritedDate?: string) =>
  extractLocalTimes(text, reference, 'Asia/Shanghai', inheritedDate)
const values = (text: string) => local(text).map((match) => match.normalizedValue)

describe('local evidence and civil time', () => {
  it('keeps the original and revised dates as separate source spans, including spaces', () => {
    const text = '请于 4 月 8 日 17 点前提交报名表。使用校外数据的同学还要随表附授权书。答辩由 4 月 10 日改至 4 月 12 日 14 点，学院将在会后统一审核。'
    const matches = local(text)
    expect(matches.map(({ start, end }) => text.slice(start, end))).toEqual([
      '4 月 8 日 17 点', '4 月 10 日', '4 月 12 日 14 点',
    ])
    expect(matches.map(({ rawText }) => rawText)).toEqual(matches.map(({ start, end }) => text.slice(start, end)))
    expect(matches.map(({ normalizedValue }) => normalizedValue)).toEqual([
      '2026-04-08T17:00:00+08:00', '2026-04-10', '2026-04-12T14:00:00+08:00',
    ])
    expect(matches.every((match) => !match.isRangeEnd)).toBe(true)
  })

  it('keeps date-only deadlines distinct from unresolved periods or clocks', () => {
    expect(local('9月24日前提交设计方案')).toMatchObject([{
      normalizedValue: '2026-09-24', precision: 'date_only', isAllDay: true,
      needsConfirmation: false, hasDate: true, hasClock: false,
    }])
    for (const text of ['下午三点前交表', '9月24日上午开会', '召开时间另行通知', '近期复核', '月底前提交']) {
      expect(local(text)).toMatchObject([{ precision: 'vague', normalizedValue: null, needsConfirmation: true }])
    }
    expect(local('没有日期的作业')).toEqual([])
  })

  it('does not silently roll invalid calendar values or broken clocks forward', () => {
    for (const text of ['2月30日15:00', '2026-02-29', '4月31日晚十二点', '5月3日25:00', '12月5日9:61']) {
      expect(local(text)).toMatchObject([{ precision: 'vague', normalizedValue: null, needsConfirmation: true }])
    }
    expect(values('2028年2月29日23:59')).toEqual(['2028-02-29T23:59:00+08:00'])
    expect(extractLocalTimes('2026-03-08 02:30', reference, 'America/New_York')[0].normalizedValue).toBeNull()
  })

  it('anchors explicit weekdays and day offsets in the stated time zone', () => {
    expect(values('今天8:15签到，明天上午九点半提交报告，下周一下午三点答辩')).toEqual([
      '2026-03-02T08:15:00+08:00', '2026-03-03T09:30:00+08:00', '2026-03-09T15:00:00+08:00',
    ])
    expect(extractLocalTimes('下周一下午三点', reference, 'UTC')[0].normalizedValue).toBe('2026-03-02T15:00:00+00:00')
    for (const text of ['本周五前提交作业', '明天回复', '周三开会', '发布后48小时内', '下次课开始前']) {
      expect(local(text)).toMatchObject([{ precision: 'relative', normalizedValue: null, needsConfirmation: true }])
    }
  })

  it('carries unambiguous date context across clocks, without inventing a day', () => {
    expect(values('10月14日8:40集合；当日11:30签字；同日17:20上传')).toEqual([
      '2026-10-14T08:40:00+08:00', '2026-10-14T11:30:00+08:00', '2026-10-14T17:20:00+08:00',
    ])
    expect(local('同日15:00答辩', '2026-09-01')[0].normalizedValue).toBe('2026-09-01T15:00:00+08:00')
    expect(values('下午三点领表，四点交表')).toEqual([null, null])
    expect(values('9月5日领表。15:00答辩')).toEqual(['2026-09-05', null])
    expect(values('9月5日领表。次日中午交表')).toEqual(['2026-09-05', '2026-09-06T12:00:00+08:00'])
    expect(values('9月5日14:00开会，会议结束后次日中午前提交报告')).toEqual(['2026-09-05T14:00:00+08:00', null])
  })

  it('separates same-day and overnight interval endpoints, including year boundaries', () => {
    for (const span of ['12月31日23:30至次日01:00', '12月31日23:30—01:00']) {
      expect(local(span)).toMatchObject([
        { normalizedValue: '2026-12-31T23:30:00+08:00', isRangeEnd: false },
        { normalizedValue: '2027-01-01T01:00:00+08:00', isRangeEnd: true },
      ])
    }
    expect(values('12月31日下午三点至五点半')).toEqual([
      '2026-12-31T15:00:00+08:00', '2026-12-31T17:30:00+08:00',
    ])
    expect(values('12月31日23:00，10:00签字')[1]).toBe('2026-12-31T10:00:00+08:00')
    expect(values('12月31日晚上11点至1点')[1]).toBe('2027-01-01T01:00:00+08:00')
    expect(values('12月31日晚上十二点至1点')[1]).toBe('2027-01-01T01:00:00+08:00')
    expect(values('2026年12月31日至1月2日')).toEqual(['2026-12-31', '2027-01-02'])
  })

  it('joins written dates to their own weekday labels and flags contradictions', () => {
    expect(values('十月十八日（星期日）下午三点开会')).toEqual(['2026-10-18T15:00:00+08:00'])
    expect(values('8月13日 (周四) 下午 3 点前提交')).toEqual(['2026-08-13T15:00:00+08:00'])
    expect(values('8月12日（周四）下午3点提交')).toEqual([null])
    expect(values('8月12日（周四）上午10点至12点')).toEqual([null, null])
  })

  it('does not silently trust a corrupted date or clock from a scan', () => {
    for (const text of ['IO 月 2I 日 I6:OO', '9月1日I6:OO', '2026年3月I7日 14:O0']) {
      expect(local(text)).toMatchObject([{ precision: 'vague', normalizedValue: null, needsConfirmation: true }])
    }
  })

  it('treats pasted numeric timestamps as one mention, including seconds and an explicit zone', () => {
    expect(values('截止时间 2026-10-12T17:30:00+08:00')).toEqual(['2026-10-12T17:30:00+08:00'])
    expect(values('截止时间 2026-10-12 17:30:25')).toEqual(['2026-10-12T17:30:25+08:00'])
    expect(values('截止时间 2026-10-12T09:30Z')).toEqual(['2026-10-12T17:30:00+08:00'])
    expect(values('2026-02-29T13:00:00+08:00')).toEqual([null])
    expect(values('2026/10/12 13:15')).toEqual(['2026-10-12T13:15:00+08:00'])
    expect(values('2026-10-12 09:00-11:00')).toEqual(['2026-10-12T09:00:00+08:00', '2026-10-12T11:00:00+08:00'])
  })

  it('understands Chinese numerals, half hours, day periods and midnight', () => {
    expect(values('8月3日清晨六点、早上八点半、上午十二点、中午一点、下午十二点、傍晚六点、夜间九点、夜里十二点')).toEqual([
      '2026-08-03T06:00:00+08:00', '2026-08-03T08:30:00+08:00', '2026-08-03T00:00:00+08:00',
      '2026-08-03T13:00:00+08:00', '2026-08-03T12:00:00+08:00', '2026-08-03T18:00:00+08:00',
      '2026-08-03T21:00:00+08:00', '2026-08-04T00:00:00+08:00',
    ])
    expect(values('4月7日凌晨两点二十五分、晚上十点半')).toEqual([
      '2026-04-07T02:25:00+08:00', '2026-04-07T22:30:00+08:00',
    ])
    expect(values('今晚22:00')).toEqual(['2026-03-02T22:00:00+08:00'])
  })

  it('does not turn numbering, durations, ratios or units into times', () => {
    expect(local('请去10号楼，提交2份材料、完成10小时实践、16:9横屏作品、讲3点要求、总计20-30页')).toEqual([])
  })
})
