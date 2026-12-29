import { describe, expect, it } from 'vitest'
import { extractLocalTimes } from './localTime'
import { buildLocalRecognition } from './pipeline'
import { validateRecognitionQuality } from './qualityValidator'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

const ocrReference = new Date('2026-03-08T00:00:00Z')
function ocrResult(content: string, timezone = 'Asia/Shanghai') {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名扫描通知', referenceTime: ocrReference, timezone, projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(validateRecognitionQuality(result, content).valid).toBe(true)
  for (const entry of result.evidence) expect(content).toContain(entry.quote)
  return result
}

describe('the same adjacent deadline construction with clean or ambiguous digits', () => {
  it.each([
    ['10月6日16:00前弄好', '2026-10-06T16:00:00+08:00'],
    ['10月6日16:00之前完成', '2026-10-06T16:00:00+08:00'],
    ['10月6日前', '2026-10-06'],
    ['10月6日16:OO前完成', null],
  ])('keeps the time and its original precision in %s', (suffix, due) => {
    const source = '请提交研究报告，' + suffix
    const result = ocrResult(source + '。')
    expect(tasksOf(result)).toHaveLength(1)
    expect(tasksOf(result)[0].description).toBe(source)
    expect(result.timePoints).toHaveLength(1)
    expect(result.timePoints[0]).toMatchObject({ normalizedValue: due, needsConfirmation: due === null, selected: due !== null })
  })
  it('respects a request to check a clean-looking time', () => {
    expect(ocrResult('请提交研究报告，10月6日16:00前弄好（时间请核对）。').timePoints)
      .toMatchObject([{ needsConfirmation: true, selected: false }])
  })
  it.each(['。', '，另有安排，', '，\n', '；'])('never crosses a boundary %j', separator => {
    const result = ocrResult('请提交研究报告' + separator + '10月6日16:00前完成。')
    expect(tasksOf(result)[0].timePointTempIds).toEqual([])
  })
  it('does not lend the next object’s deadline to an earlier one', () => {
    const result = ocrResult('请提交研究报告，10月6日16:00前另交项目书。')
    expect(tasksOf(result).map(t => t.timePointTempIds)).toEqual([[], ['time-1']])
  })
})

describe('untrusted date and clock glyphs in a scanned notice', () => {
  it.each(['Asia/Shanghai', 'America/New_York'])('binds an adjacent, objectless deadline only as a review item in %s', zone => {
    const quote = '田野调 查要交登记 表和保 险凭证，IO月2I日I6:OO前弄好（时间请核对）'
    const result = ocrResult(quote + '。', zone)
    const tasks = tasksOf(result)
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({ title: '交登记表和保险凭证', description: quote })
    expect(result.timePoints).toMatchObject([{
      tempId: tasks[0].timePointTempIds[0], relatedTaskTempIds: [tasks[0].tempId], rawText: 'IO月2I日I6:OO前',
      precision: 'vague', normalizedValue: null, isAllDay: false, needsConfirmation: true, selected: false,
    }])
    const [point] = result.timePoints
    expect(result.evidence.some(e => point.evidenceIds.includes(e.id) && e.quote === quote)).toBe(true)
    expect(result.ambiguities.some(a => a.evidenceIds.some(id => point.evidenceIds.includes(id)) && a.message.includes('核对'))).toBe(true)
    expect(result.quality.needsHumanReview).toBe(true)
  })

  it.each([
    'I O月2 I日I 6:O O', 'ＩＯ月２Ｉ日Ｉ６：ＯＯ', '10月21日16：oo', '10月21日I6：oo',
    'l0月2l日16:0O', '1O月21日16:00', '2O26年10月21日16:00', 'IO 月 2I 日 I6:OO',
    '10月21日上午l0:3o', '10月21日上午 l0:3o', '10 月 21 日 16:O 0', '10月21日16点oo分',
  ])('does not trust or truncate %s', rawText => {
    const content = '请于' + rawText + '前提交登记表。'
    const matches = extractLocalTimes(content, ocrReference, 'Asia/Shanghai', '2026-06-08')
    expect(matches).toMatchObject([{ rawText, normalizedValue: null, precision: 'vague', needsConfirmation: true }])
    expect(content.slice(matches[0].start, matches[0].end)).toBe(rawText)
    expect(ocrResult(content).timePoints).toMatchObject([{
      rawText: rawText + '前', normalizedValue: null, selected: false, isAllDay: false,
    }])
  })

  it.each([
    '编号ABCIO月2I日I6:OO条目', '编号：IO月2I日I6:OO', '编码IO月OO日IO:OO',
    '参赛编号BIO:OOAA', '填写I6:OO材料编号', '用序列号IO:OO登记', 'ISO 文档与 I/O 接口',
    '教室I6号楼O2室，1O份表，2I页材料', '作业标题为 AI 月报和 IO 说明',
  ])('rejects ordinary text and identifiers in %s', text => {
    expect(extractLocalTimes(text, ocrReference, 'Asia/Shanghai')).toEqual([])
  })

  it.each(['。', '\n', '；', '，另有安排，'])('does not attach a detached fragment across %s', separator => {
    const result = ocrResult('请提交报告' + separator + 'IO月2I日I6:OO前弄好。')
    expect(tasksOf(result)[0].timePointTempIds).toEqual([])
  })

  it('does not use a damaged date to resolve an interval end or another clause', () => {
    const source = '请于ＩＯ月２Ｉ日Ｉ６：ＯＯ至18:00参加交流会，19:00提交报告。'
    const result = ocrResult(source)
    expect(result.timePoints.map(t => [t.rawText, t.normalizedValue])).toEqual([
      ['ＩＯ月２Ｉ日Ｉ６：ＯＯ', null], ['18:00', null], ['19:00', null],
    ])
    expect(result.events).toMatchObject([{ selected: false }])
  })

  it('preserves independent real clocks on both sides and does not override an earlier task', () => {
    const source = '10月20日9:00前交报告，IO月2I日I6:OO前上传照片；10月22日12:00前交表。'
    const result = ocrResult(source)
    expect(result.timePoints.map(t => [t.rawText, t.normalizedValue])).toEqual([
      ['10月20日9:00前', '2026-10-20T09:00:00+08:00'],
      ['IO月2I日I6:OO前', null],
      ['10月22日12:00前', '2026-10-22T12:00:00+08:00'],
    ])
    const alreadyTimed = ocrResult('10月20日9:00前交报告，IO月2I日I6:OO前弄好。')
    expect(alreadyTimed.timePoints).toMatchObject([{ normalizedValue: '2026-10-20T09:00:00+08:00' }])
  })
})
