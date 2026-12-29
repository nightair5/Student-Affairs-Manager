import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { isRecognitionResult } from './schema'
import { tasksOf } from './reviewSelection'

function read(content: string, referenceTime = '2026-03-08T00:00:00Z') {
  const g = buildLocalRecognition({ content, sourceType: 'text', sourceTitle: '匿名日程',
    timezone: 'Asia/Shanghai', projects: [], referenceTime: new Date(referenceTime) })
  expect(isRecognitionResult(g)).toBe(true)
  expect(g.evidence.every(e => content.includes(e.quote))).toBe(true)
  return g
}

const unknown = { normalizedValue: null, selected: false, needsConfirmation: true }

describe('explicit month headings over dated list entries', () => {
  it.each([
    ['2027 年 4 月安排：', '2027-04', '\r\n'],
    ['4月份日程：', '2026-04', '，'],
    ['明年四月工作安排如下：', '2027-04', '；'],
    ['【2027年4月时间表】', '2027-04', '。'],
  ])('links each original day to %s without creating a deadline for the heading', (heading, month, line) => {
    const g = read(heading + (line === '\r\n' ? line : '') + '一、8日17点前提交报名表' + line
      + '二、10号前上传授权书' + line + '三、12日14点至16点参加答辩。')
    expect(tasksOf(g).map(t => t.title)).toEqual(['提交报名表', '上传授权书'])
    expect(g.events).toMatchObject([{ title: '参加答辩', selected: true }])
    expect(g.timePoints).toMatchObject([
      { rawText: '8日17点前', normalizedValue: month + '-08T17:00:00+08:00' },
      { rawText: '10号前', normalizedValue: month + '-10', isAllDay: true },
      { rawText: '12日14点', normalizedValue: month + '-12T14:00:00+08:00' },
      { rawText: '16点', normalizedValue: month + '-12T16:00:00+08:00' },
    ])
    for (const t of g.timePoints) {
      expect(t.selected).toBe(true)
      const quotes = g.evidence.filter(e => t.evidenceIds.includes(e.id)).map(e => e.quote)
      expect(quotes).toContain(heading)
      expect(quotes.some(q => q.includes(t.rawText))).toBe(true)
    }
  })

  it('keeps the month available across details belonging to the same entry', () => {
    const g = read('2027年4月安排：\n8日提交初稿，提交渠道：教务处。\n10日提交终稿。')
    expect(g.timePoints).toMatchObject([{ normalizedValue: '2027-04-08' }, { normalizedValue: '2027-04-10' }])
  })

  it('retains the month and day citations for each clock in a nested schedule', () => {
    const g = read('2027年4月安排：\n8日一天三步：8:40拿审批单，11:30前找导师签字，17:20前传扫描版。')
    expect(g.timePoints).toHaveLength(3)
    for (const t of g.timePoints) {
      expect(t.normalizedValue?.slice(0, 10)).toBe('2027-04-08')
      expect(g.evidence.filter(e => t.evidenceIds.includes(e.id)).map(e => e.quote))
        .toEqual(expect.arrayContaining(['2027年4月安排：', '8日一天三步：']))
    }
  })

  it('does not continue the header past a cross-month interval', () => {
    const g = read('2027年4月安排：\n8日14点至5月1日15点参加培训。\n10日提交终稿。')
    expect(g.timePoints).toMatchObject([
      { normalizedValue: '2027-04-08T14:00:00+08:00' }, { normalizedValue: '2027-05-01T15:00:00+08:00' }, unknown,
    ])
  })

  it('switches sections, checks leap days and never assumes a day for a bare clock', () => {
    const g = read('2027年2月安排：\n29日提交初稿\n2028年2月安排：\n29日提交终稿\n2028年4月安排：\n17点前提交报告')
    expect(g.timePoints).toMatchObject([unknown, { normalizedValue: '2028-02-29' }, unknown])
  })

  it('requires a year near the year boundary and checks weekdays with the assembled date', () => {
    const g = read('1月安排：\n8日交报告\n2027年1月安排：\n8日（周五）参加培训\n9日（周五）参加答辩', '2026-12-29T04:00:00Z')
    expect(g.timePoints).toMatchObject([unknown, { normalizedValue: '2027-01-08' }, unknown])
    expect(g.ambiguities.some(a => a.field === '年份')).toBe(true)
  })

  it.each(['\n\n', '\n注意事项：\n', '\n请检查学号。\n', '\n另一个通知：'])('ends the schedule at %j', separator => {
    const g = read('2027年4月安排：\n8日交报名表' + separator + '12日14点参加答辩')
    expect(g.timePoints).toMatchObject([{ normalizedValue: '2027-04-08' }, unknown])
  })

  it.each(['4月会议记录：', '请提交4月计划：', '第4月安排：', '4月安排已经取消。', '4月8日17点前提交报名表。'])('does not use %s as a monthly schedule', text => {
    expect(read(text + '\n12日14点参加答辩').timePoints.at(-1)).toMatchObject(unknown)
  })

  it('respects a self-contained replacement date and a different calendar context', () => {
    const g = read('2027年4月安排：\n8日提交初稿\n2027年5月1日提交终稿\n12日参加答辩')
    expect(g.timePoints).toMatchObject([{ normalizedValue: '2027-04-08' }, { normalizedValue: '2027-05-01' }, unknown])
  })
})
