import { describe, expect, it } from 'vitest'
import { createExtractionDraft } from '../lib/workspace'
import { extractLocalTimes } from './localTime'
import { buildLocalRecognition } from './pipeline'
import { updateReviewItem } from './reviewEdits'
import { tasksOf } from './reviewSelection'
import { reviewPlanInput } from './reviewState'
import { isRecognitionResult } from './schema'

const referenceTime = new Date('2026-12-29T10:00:00+08:00')
const timezone = 'Asia/Shanghai'
const times = (text: string) => extractLocalTimes(text, referenceTime, timezone)
const pending = { normalizedValue: null, needsConfirmation: true, selected: false }

function read(content: string) {
  const g = buildLocalRecognition({ content, sourceType: 'text', sourceTitle: '校园通知', referenceTime, timezone, projects: [] })
  expect(isRecognitionResult(g)).toBe(true)
  expect(g.evidence.every(e => content.includes(e.quote))).toBe(true)
  return g
}

describe('an unqualified January date in December needs a year', () => {
  it('keeps the original deadlines and their owners, without confirming a year', () => {
    const due = '以上材料均须在1月8日17点前提交，提交渠道：课程系统'
    const event = '1月12日14点参加答辩'
    const g = read('第一阶段：\n1．提交申请表。\n2．上传授权书。\n' + due + '。\n第二阶段：\n' + event + '。')
    expect(tasksOf(g)).toMatchObject([{ title: '提交申请表', selected: true }, { title: '上传授权书', selected: true }])
    expect(g.events).toMatchObject([{ title: '参加答辩', description: event, selected: false }])
    expect(g.timePoints).toMatchObject([
      { ...pending, rawText: '1月8日17点前' }, { ...pending, rawText: '1月8日17点前' },
      { ...pending, rawText: '1月12日14点', type: 'event_start' },
    ])
    for (const point of g.timePoints) {
      const quote = point.type === 'event_start' ? event : due
      const ref = g.evidence.find(e => e.quote === quote && point.evidenceIds.includes(e.id))
      expect(g.ambiguities.some(a => a.message.includes('年份') && ref && a.evidenceIds.includes(ref.id))).toBe(true)
    }
  })

  it('keeps only the clocks under an undated-year schedule heading and asks once', () => {
    const heading = '1月8日安排：'
    const g = read(heading + '09:30参加培训，11:30提交表格。')
    expect(g.timePoints).toMatchObject([{ ...pending, rawText: '09:30' }, { ...pending, rawText: '11:30' }])
    const anchor = g.evidence.find(e => e.quote === heading)
    expect(g.ambiguities.filter(a => a.message.includes('年份') && anchor && a.evidenceIds.includes(anchor.id))).toHaveLength(1)
  })

  it('requires a date edit before confirming and preserves the original quote', () => {
    const g = read('1月8日17点前提交报告。')
    const [task] = tasksOf(g)
    const draft = createExtractionDraft('source', [{
      id: task.tempId, title: task.title, description: task.description, deadline: '', category: '其他',
      estimatedMinutes: 30, nextAction: task.title, confidence: '高', priority: '中', evidence: task.description, materials: [],
    }], referenceTime.toISOString(), g)
    expect(reviewPlanInput(draft, []).error).toContain('截止时间')
    const edit = updateReviewItem(draft, draft.items[0].id, { deadline: '2027-01-08T17:00' })
    expect(reviewPlanInput(edit, []).error).toBe('')
    expect(edit.recognitionResult?.timePoints).toMatchObject([{
      normalizedValue: '2027-01-08T17:00', rawText: '1月8日17点前', selected: true, evidenceIds: g.timePoints[0].evidenceIds,
    }])
    expect(g.timePoints[0]).toMatchObject(pending)
  })

  it.each(['1月1日', '01月08日 17:00', '一月八号下午五点', '1/8 17:00'])('preserves %s without guessing', text => {
    expect(times(text)).toMatchObject([{ rawText: text, normalizedValue: null, needsConfirmation: true }])
  })

  it.each([
    ['2027年1月1日', '2027-01-01'], ['2026-01-08', '2026-01-08'], ['2025/01/08', '2025-01-08'],
    ['明年1月1日', '2027-01-01'], ['今年1月8日', '2026-01-08'], ['去年1月8日17点', '2025-01-08T17:00:00+08:00'],
    ['明年 一 月 八 号 17 点', '2027-01-08T17:00:00+08:00'], ['12月3日17点', '2026-12-03T17:00:00+08:00'],
    ['11月30日', '2026-11-30'], ['本月5日17点', '2026-12-05T17:00:00+08:00'], ['下个月8号17点', '2027-01-08T17:00:00+08:00'],
  ])('honors an explicit year or independent anchor in %s', (text, value) => {
    expect(times(text)).toMatchObject([{ rawText: text, normalizedValue: value, needsConfirmation: false }])
  })

  it.each([
    ['明年1/8 17:00', '2027-01-08T17:00:00+08:00'],
    ['今年1/8 17:00', '2026-01-08T17:00:00+08:00'],
    ['本年一月三日', '2026-01-03'],
    ['后年2月29日', '2028-02-29'],
    ['前年2月29日', '2024-02-29'],
    ['二〇二七年一月八日', '2027-01-08'],
    ['二零二六年1月8日17点', '2026-01-08T17:00:00+08:00'],
  ])('keeps the original named year for %s', (rawText, normalizedValue) => {
    expect(times(rawText)).toMatchObject([{ rawText, normalizedValue, needsConfirmation: false }])
  })

  it.each([
    ['2026-11-18', '1月10日14点'], ['2026-12-29', '二月十号上午十点'],
    ['2026-12-29', '3/1 12:00'], ['2026-10-01', '2月5日16点'],
  ])('asks when the same month in the coming year is closer than the past date (%s, %s)', (date, rawText) => {
    const points = extractLocalTimes(rawText, new Date(date + 'T09:00:00+08:00'), timezone)
    expect(points).toMatchObject([{ rawText, normalizedValue: null, yearMissing: true, needsConfirmation: true }])
  })

  it('respects an explicit year at both ends of a long interval and flags an ambiguous end', () => {
    expect(times('2026年11月5日到2027年2月8日').map(t => t.normalizedValue)).toEqual(['2026-11-05', '2027-02-08'])
    expect(times('11月5日到2月8日').map(t => t.normalizedValue)).toEqual(['2026-11-05', null])
    expect(times('明年2月5日至2月8日').map(t => t.normalizedValue)).toEqual(['2027-02-05', '2027-02-08'])
  })

  it('uses the relative month as a calendar anchor without treating a missing clock as all-day', () => {
    const [day, start, end] = times('下个月5日后，4月9日至10日')
    expect(day).toMatchObject({ rawText: '下个月5日', precision: 'relative', normalizedValue: null, needsConfirmation: true })
    expect([start.normalizedValue, end.normalizedValue]).toEqual(['2027-04-09', '2027-04-10'])
    expect(times('下个月5日17点后，4月9日至10日').map(t => t.normalizedValue)).toEqual([
      '2027-01-05T17:00:00+08:00', '2027-04-09', '2027-04-10',
    ])
  })

  it.each(['明年1月5日后，4月9日至10日', '2027年1月5日、4月9日至10日'])(
    'keeps an established future year within the date list %s', text => {
      expect(times(text).map(t => t.normalizedValue)).toEqual(['2027-01-05', '2027-04-09', '2027-04-10'])
    },
  )

  it('does not use a prior activity or previous sentence to guess a year', () => {
    for (const text of ['今天9点开会，1月8日17点交报告', '明年1月5日开会。1月8日17点交报告']) {
      expect(times(text).at(-1)).toMatchObject({ rawText: '1月8日17点', normalizedValue: null, yearMissing: true })
    }
  })

  it('keeps a previous week unresolved and does not invent a day in a named month', () => {
    for (const text of ['上周一17点', '今年1月', '明年1月']) {
      expect(times(text)).toMatchObject([{ rawText: text, normalizedValue: null, needsConfirmation: true }])
    }
  })

  it('applies the check in the reference zone and leaves nearby January dates alone', () => {
    const instant = new Date('2026-12-31T17:00:00Z')
    const text = '1月8日17点'
    expect(extractLocalTimes(text, instant, timezone)[0].normalizedValue).toBe('2027-01-08T17:00:00+08:00')
    expect(extractLocalTimes(text, instant, 'America/New_York')[0].normalizedValue).toBeNull()
  })

  it('retains the range year but cannot resolve an unanchored January interval', () => {
    expect(times('12月31日23点至1月1日01点').map(p => p.normalizedValue)).toEqual([
      '2026-12-31T23:00:00+08:00', '2027-01-01T01:00:00+08:00',
    ])
    expect(times('明年1月1日至1月2日').map(p => p.normalizedValue)).toEqual(['2027-01-01', '2027-01-02'])
    expect(times('1月8日14点至16点').map(p => p.normalizedValue)).toEqual([null, null])
  })

  it('keeps a historical document name distinct from the current deadline', () => {
    const g = read('12月30日17点前提交去年1月8日的出勤记录。')
    expect(tasksOf(g)).toMatchObject([{ title: '提交去年1月8日的出勤记录' }])
    expect(g.timePoints).toMatchObject([{ rawText: '12月30日17点前', normalizedValue: '2026-12-30T17:00:00+08:00' }])
  })
})
