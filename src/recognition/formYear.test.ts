import { describe, expect, it } from 'vitest'
import { createExtractionDraft } from '../lib/workspace'
import { buildLocalRecognition, recognitionToLegacySuggestions } from './pipeline'
import { updateReviewItem } from './reviewEdits'
import { tasksOf } from './reviewFacts'
import { reviewPlanInput } from './reviewState'
import { isRecognitionResult } from './schema'

const referenceTime = new Date('2026-12-29T10:00:00+08:00')
function read(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名表单通知', projects: [], referenceTime, timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(e => content.includes(e.quote))).toBe(true)
  return result
}

describe('跨年未写全日期仍保留各步，缺年时间由学生补充', () => {
  for (const first of ['2027年', '', '明年']) for (const last of ['', '2027年']) {
    const start = first + '4月7日前'
    const end = last + '4月10日17点前'
    it.each([
      '请于' + start + '填写报名表，' + end + '提交。',
      '请于' + start + '填写，' + end + '提交报名表。',
      '请于' + start + '填写报名表，' + end + '提交报名表。',
    ])('不猜交件或填写的年份 %s', content => {
      const r = read(content + '报名表格式为PDF。报名表命名为姓名加学号。报名表提交渠道：教学平台。报名表须附成绩单。')
      const tasks = tasksOf(r)
      expect(tasks).toMatchObject([
        { title: '填写报名表', selected: true, dependencyTempIds: [] },
        { title: '提交报名表', selected: true, dependencyTempIds: [tasks[0].tempId] },
      ])
      expect(r.timePoints).toMatchObject([
        { rawText: start, selected: !!first, normalizedValue: first ? '2027-04-07' : null },
        { rawText: end, selected: !!last, normalizedValue: last ? '2027-04-10T17:00:00+08:00' : null },
      ])
      expect(r.materials).toMatchObject([
        { name: '报名表', submissionChannel: null, formatRequirements: [] },
        { name: '报名表', submissionChannel: '教学平台', formatRequirements: ['PDF'], namingRequirements: ['姓名加学号'] },
        { name: '成绩单', submissionChannel: '教学平台' },
      ])
      for (const [i, point] of r.timePoints.entries()) {
        expect(point.relatedTaskTempIds).toEqual([tasks[i].tempId])
        if (!point.selected) expect(r.ambiguities.some(a => a.message.includes('年份') && a.message.includes(point.rawText))).toBe(true)
      }
    })
  }
  it.each(['2027年', ''])('中间步骤也不能丢 %s', year => {
    const r = read('请于' + year + '4月7日前填写报名表，4月9日前打印，4月10日17点前交到教务处。')
    const tasks = tasksOf(r)
    expect(tasks.map(t => t.title)).toEqual(['填写报名表', '打印报名表', '交报名表'])
    expect(tasks.map(t => t.dependencyTempIds)).toEqual([[], [tasks[0].tempId], [tasks[1].tempId]])
    expect(r.timePoints.map(t => t.selected)).toEqual([!!year, false, false])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual([year ? '2027-04-07' : null, null, null])
    expect(r.materials.map(m => m.submissionChannel)).toEqual([null, null, '教务处'])
  })
  it('补齐年份只改交件，不改填写原日期、原文和关联', () => {
    const r = read('请于2027年4月7日前填写，4月10日17点前提交报名表。')
    const draft = createExtractionDraft('source', recognitionToLegacySuggestions(r), referenceTime.toISOString(), r)
    expect(draft.items).toHaveLength(2)
    expect(reviewPlanInput(draft, []).error).toContain('提交报名表')
    const edit = updateReviewItem(draft, draft.items[1].id, { deadline: '2027-04-10T17:00' })
    expect(reviewPlanInput(edit, []).error).toBe('')
    expect(edit.recognitionResult?.timePoints[0]).toEqual(r.timePoints[0])
    expect(edit.recognitionResult?.timePoints[1]).toMatchObject({
      normalizedValue: '2027-04-10T17:00', selected: true, rawText: '4月10日17点前', evidenceIds: r.timePoints[1].evidenceIds,
    })
    expect(r.timePoints[1].normalizedValue).toBeNull()
  })
  it.each(['请于2027年4月7日前填写报名表，4月10日17点前提交。', '请于4月7日前填写，4月10日17点前提交报名表。'])(
    '取消整组 %s', text => {
      const result = read(text + '报名表须附成绩单。以上均取消。')
      expect(tasksOf(result).some(t => t.selected)).toBe(false)
      expect(result.timePoints.some(t => t.selected)).toBe(false)
      expect(result.ambiguities.some(a => a.field === '提交要求')).toBe(true)
    })
  it.each(['无需提交', '由班长提交', '学院统一提交', '请确认是否提交', '提交？', '自愿打印', '提交成绩单'])('不借给 %s', tail => {
    const result = read('请于2027年4月7日前填写报名表，4月10日17点前' + tail + '。')
    expect(tasksOf(result).some(t => t.selected && t.actionObject === '报名表' && t.actionVerb !== '填写')).toBe(false)
  })
})
