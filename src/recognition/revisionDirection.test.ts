import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { isRecognitionResult } from './schema'
import { tasksOf } from './reviewFacts'

function read(content: string) {
  const result = buildLocalRecognition({ content, sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date('2026-03-08T00:00:00Z'), timezone: 'Asia/Shanghai', projects: [] })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(ref => content.includes(ref.quote))).toBe(true)
  return result
}
const original = '请于4月10日17点前提交报告，'
const pending = { selected: false, needsConfirmation: true, normalizedValue: null }

describe('the direction of a date revision', () => {
  it.each(['顺延至', '截止顺延到', '截止日期延期至', '报告截止时间延后至', '截止时间推迟至', '截止延长到', '现顺延至'])('supports %s as a replacement, preserving an explicit task', label => {
    const g = read(original + label + '12日14点。')
    expect(tasksOf(g)).toMatchObject([{ title: '提交报告', selected: true }])
    expect(g.timePoints).toMatchObject([{ rawText: '12日14点', normalizedValue: '2026-04-12T14:00:00+08:00', selected: true }])
    expect(g.ambiguities.some(a => a.field === '原截止时间' && a.message.includes('4月10日17点'))).toBe(true)
  })

  it.each(['截止时间现顺延至', '现截止日期顺延至', '报告截止日期已顺延至', '截止日期再次延期至'])('accepts a qualified deadline label %s', part => {
    expect(read(original + part + '12日。').timePoints).toMatchObject([{ normalizedValue: '2026-04-12' }])
  })

  it.each(['能否顺延至12日？', '顺延至12日吗？', '顺延至12日？', '未顺延至12日。', '不会延期到12日。'])('keeps an inline request or denial out of the object name and deadline: %s', part => {
    const g = read('原定4月10日提交报告' + part)
    expect(tasksOf(g).map(t => t.title)).toEqual(['提交报告'])
    expect(g.materials.map(m => m.name)).toEqual(['报告'])
    expect(g.timePoints).toMatchObject([{ normalizedValue: '2026-04-10', selected: true }])
    expect(g.ambiguities.every(a => a.field !== '原截止时间')).toBe(true)
  })

  it.each(['顺延到12日吗？', '顺延到12日？', '能否顺延到12日？', '不会延期至12日。'])('does not treat an unasserted event change as final: %s', part => {
    const g = read('答辩由4月10日' + part)
    expect(g.events.map(e => e.title)).toEqual(['答辩'])
    expect(g.timePoints).toMatchObject([{ normalizedValue: '2026-04-10' }])
    expect(g.ambiguities.every(a => a.field !== '原活动时间')).toBe(true)
  })

  it.each(['原定4月10日提交报告可能改为12日。', '答辩由4月10日暂定顺延到12日。'])('presents the proposed date without retiring the original: %s', text => {
    const g = read(text)
    expect(g.timePoints).toMatchObject([{ rawText: '12日', ...pending }])
    expect(g.ambiguities.map(a => a.field)).toContain('暂定时间')
    expect(g.ambiguities.every(a => !/^原/u.test(a.field))).toBe(true)
  })

  it('does not make the old appointment active when the new time is still pending', () => {
    const g = read(original + '截止延期至待定。')
    expect(g.timePoints).toMatchObject([{ ...pending, rawText: '待定' }])
    expect(g.ambiguities.some(a => a.field === '原截止时间')).toBe(true)
  })

  it('holds both endpoints of a contradictory interval', () => {
    const g = read('4月10日17点开会，延期至4月9日17点至18点。')
    expect(g.timePoints).toMatchObject([{ ...pending, type: 'event_start' }, { ...pending, type: 'event_end' }])
    expect(g.ambiguities.filter(a => a.field === '日期核对')).toHaveLength(1)
  })

  it.each(['顺延到12日？', '截止延期至12日?', '延期至12日？', '是否延期至12日？', '截止日期不会顺延到12日。', '暂不顺延至12日。', '申请顺延至12日。'])('does not reschedule a task based on %s', part => {
    const g = read(original + part)
    expect(g.timePoints).toMatchObject([{ normalizedValue: '2026-04-10T17:00:00+08:00', selected: true }])
    expect(g.ambiguities.every(a => a.field !== '原截止时间')).toBe(true)
  })

  it.each([
    [original + '顺延至8日。', '8日'],
    [original + '延期至4月9日。', '4月9日'],
    [original + '提前到12日。', '12日'],
    [original + '提前到18点。', '18点'],
    [original + '截止时间顺延至15点。', '15点'],
    ['请于5月10日交报告，延期到下月3日17点。', '下月3日17点'],
    ['答辩由4月30日延期至1日14点。', '1日14点'],
    ['答辩由4月30日提前至5月1日。', '5月1日'],
    ['4月30日开会，延期到1日。', '1日'],
    ['4月30日14点开会，请带纸笔，会议延期至1日。', '1日'],
    ['4月10日14点开会，改至12日14点，再提前至13日。', '13日'],
  ])('does not schedule either side of contradictory revision %s', (text, rawText) => {
    const g = read(text)
    expect(g.timePoints).toMatchObject([{ ...pending, rawText }])
    expect(g.events.every(e => !e.selected)).toBe(true)
    expect(g.ambiguities.some(a => /提前|顺延|延期|推迟|延后/u.test(a.message) && a.message.includes(rawText))).toBe(true)
    expect(g.ambiguities.some(a => /^原/u.test(a.field) && a.message.includes('待确认'))).toBe(true)
    if (text.includes('带纸笔')) expect(tasksOf(g).map(t => t.title)).toEqual(['带纸笔'])
  })

  it.each([
    [original + '改为8日。', '2026-04-08'],
    [original + '提前至8日。', '2026-04-08'],
    [original + '顺延到18点。', '2026-04-10T18:00:00+08:00'],
    ['答辩由4月30日顺延到5月1日14点。', '2026-05-01T14:00:00+08:00'],
    ['4月30日开会，提前至1日。', '2026-04-01'],
    ['4月30日开会，改到4月1日。', '2026-04-01'],
    ['2026年12月31日开会，顺延至2027年1月1日。', '2027-01-01'],
    ['4月10日开会，顺延至12日，再提前至11日。', '2026-04-11'],
  ])('resolves a consistent revision %s', (text, normalizedValue) => {
    expect(read(text).timePoints).toMatchObject([{ normalizedValue, selected: true }])
  })

  it.each(['4月30日改为1日开会。', '4月30日开会，改至1日。', '请于4月30日交初稿，改到1日。'])('leaves a large backward jump with a missing month for review in %s', text => {
    expect(read(text).timePoints).toMatchObject([{ rawText: '1日', ...pending }])
  })

  it('does not silently reverse the month of the second task or detach its original text', () => {
    const g = read('请于4月30日17点前提交报名表，2日12点前提交作品。')
    expect(tasksOf(g).map(t => t.title)).toEqual(['提交报名表', '提交作品'])
    expect(g.timePoints).toMatchObject([{ normalizedValue: '2026-04-30T17:00:00+08:00' }, { ...pending, rawText: '2日12点前' }])
    expect(g.ambiguities.some(a => a.message.includes('月份'))).toBe(true)
  })

  it('does not override an explicit heading with a nearer month', () => {
    expect(read('2027年4月安排：30日交作品，2日交报告。').timePoints.map(t => t.normalizedValue))
      .toEqual(['2027-04-30', '2027-04-02'])
  })
})
