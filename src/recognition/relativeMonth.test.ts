import { describe, expect, it } from 'vitest'
import { localGraph } from './localGraph'
import { extractLocalTimes } from './localTime'

const yearEnd = new Date('2023-12-31T02:00:00Z')
const zone = 'Asia/Shanghai'
const times = (text: string, previous?: string) => extractLocalTimes(text, yearEnd, zone, previous)
const unresolved = { precision: 'relative', normalizedValue: null, needsConfirmation: true }

function graph(content: string) {
  const result = localGraph({ content, sourceType: 'text', sourceTitle: '匿名通知', timezone: zone, referenceTime: yearEnd, projects: [] })
  for (const ref of result.evidence) expect(content).toContain(ref.quote)
  const point = (id?: string | null) => result.timePoints.find(t => t.tempId === id)
  return {
    ...result,
    task: (title: string) => point(result.tasks.find(t => t.title === title)?.timePointTempIds[0]),
    event: (title: string) => point(result.events.find(e => e.title === title)?.startTimePointTempId),
  }
}

describe('relative months use the reference calendar, never the previous task month', () => {
  it('retains the whole date and evidence for independent tasks after a meeting', () => {
    const g = graph('今天14点参加培训，下个月1日12点前提交报告，下下个月二十九号上午十点上传照片，本月31号18点参加讲座。')
    expect(g.event('参加培训')?.normalizedValue).toBe('2023-12-31T14:00:00+08:00')
    expect(g.task('提交报告')).toMatchObject({
      rawText: '下个月1日12点前', normalizedValue: '2024-01-01T12:00:00+08:00', selected: true,
    })
    expect(g.task('上传照片')).toMatchObject({
      rawText: '下下个月二十九号上午十点', normalizedValue: '2024-02-29T10:00:00+08:00', selected: true,
    })
    expect(g.event('参加讲座')?.normalizedValue).toBe('2023-12-31T18:00:00+08:00')
    const refs = g.task('提交报告')?.evidenceIds ?? []
    expect(g.evidence.some(e => refs.includes(e.id) && e.quote === '下个月1日12点前提交报告')).toBe(true)
  })

  it.each([
    ['下 下 个 月 29 号 09:00', '2024-02-29T09:00:00+08:00'],
    ['下月二日早上八点半', '2024-01-02T08:30:00+08:00'],
    ['下个月 1 日（周一） 14:15', '2024-01-01T14:15:00+08:00'],
    ['下下月二十九日23点', '2024-02-29T23:00:00+08:00'],
    ['这个月三十一号23:30', '2023-12-31T23:30:00+08:00'],
    ['本月5日中午', '2023-12-05T12:00:00+08:00'],
  ])('anchors %s in the reference month, preserving spaces and offsets', (phrase, expected) => {
    const input = '请于' + phrase + '参加讲座。'
    const found = times(input, '2022-05-22')
    expect(found).toMatchObject([{ rawText: phrase, normalizedValue: expected, precision: 'exact' }])
    expect(input.slice(found[0].start, found[0].end)).toBe(phrase)
  })

  it('resolves the reference month in the specified zone and uses the future local offset', () => {
    const now = new Date('2024-01-31T18:00:00Z')
    const phrase = '下个月12日14点'
    expect(extractLocalTimes(phrase, now, zone)[0].normalizedValue).toBe('2024-03-12T14:00:00+08:00')
    expect(extractLocalTimes(phrase, now, 'America/New_York')[0].normalizedValue).toBe('2024-02-12T14:00:00-05:00')
    expect(extractLocalTimes('下下个月十二日14点', now, 'America/New_York')[0].normalizedValue)
      .toBe('2024-03-12T14:00:00-04:00')
  })

  it('checks both endpoints across year end and leap day without rolling a bad date', () => {
    expect(times('本月31日23:30至下月1号01:00').map(t => t.normalizedValue)).toEqual([
      '2023-12-31T23:30:00+08:00', '2024-01-01T01:00:00+08:00',
    ])
    expect(times('下下月29日23点至次日1点').map(t => t.normalizedValue)).toEqual([
      '2024-02-29T23:00:00+08:00', '2024-03-01T01:00:00+08:00',
    ])
    expect(extractLocalTimes('下个月29号12点', new Date('2025-01-31T03:00:00Z'), zone))
      .toMatchObject([unresolved])
  })

  it.each([
    '下下月30日12点', '下月32号12点', '本月0日12点', '下个月1日（周二）12点',
    '下下下个月1日12点', '下个月十号', '下个月底12点', '下月初12点', '下个月中旬12点',
    '下个月12点', '每月1日12点', '下个月下午三点', '月初12点', '3月中旬12点',
  ])('does not silently use the previous event date for %s', phrase => {
    const g = graph('今天14点参加培训，' + phrase + '前提交报告，2024年3月5日15点上传照片。')
    expect(g.task('提交报告')).toMatchObject({ ...unresolved, rawText: phrase + '前', selected: false })
    expect(g.task('上传照片')?.normalizedValue).toBe('2024-03-05T15:00:00+08:00')
  })

  it('preserves negation, standalone day uncertainty and venue numbers', () => {
    const g = graph('答辩不是下个月一日12点举行，下个月二日17点无需提交报告。')
    expect(g.event('答辩')).toMatchObject({ ...unresolved, selected: false })
    expect(g.tasks).toEqual([])
    expect(times('1号12点')).toMatchObject([{ normalizedValue: null, needsConfirmation: true }])
    expect(times('请到1号楼集合')).toEqual([])
    expect(times('下个月1号楼12点集合', '2023-12-31').some(t => t.normalizedValue)).toBe(false)
    expect(times('下个月第一个工作日12点提交报告', '2023-12-31').some(t => t.normalizedValue)).toBe(false)
  })

  it.each([
    ['下月', '交论文'], ['下个月', '提交报告'], ['下月初', '提交报告'], ['下个月底前', '提交申请表'],
    ['下个月第一个工作日12点前', '提交报告'], ['下个月第一个周一12点前', '提交报告'],
    ['下个月最后一个工作日17点前', '提交报告'], ['本月内', '提交申请书'],
  ])('retains the unresolved month expression rather than just its clock in %s', (phrase, title) => {
    const g = graph('今天14点参加培训，请在' + phrase + title + '。')
    expect(g.task(title)).toMatchObject({ ...unresolved, rawText: phrase, selected: false })
    expect(g.timePoints).toHaveLength(2)
  })
  it('keeps the vague month of a defence separate from an earlier event', () => {
    const g = graph('今天14点参加培训，下月中旬参加答辩。')
    expect(g.event('参加答辩')).toMatchObject({ ...unresolved, rawText: '下月中旬', selected: false })
    expect(g.events[1].selected).toBe(false)
  })
  it('keeps dates out of ordinary material names', () => {
    const g = graph('今天14点前提交本月计划，明天10点前上传上月记录。')
    expect(g.tasks.map(t => t.title)).toEqual(['提交本月计划', '上传上月记录'])
    expect(g.timePoints.map(t => t.normalizedValue)).toEqual(['2023-12-31T14:00:00+08:00', '2024-01-01T10:00:00+08:00'])
  })
})
