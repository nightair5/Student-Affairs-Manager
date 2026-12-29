import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function parse(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名办理说明', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(e => content.includes(e.quote))).toBe(true)
  const tasks = tasksOf(result)
  return { ...result, tasks, titles: tasks.map(t => t.title) }
}

describe('ordered instructions and prerequisite results', () => {
  it.each([
    ['先填写报名表再上传成绩单。', '填写报名表', '上传成绩单'],
    ['请先提交申请表，再领取证书。', '提交申请表', '领取证书'],
    ['填写申请表后上传扫描件。', '填写申请表', '上传扫描件'],
    ['请于3月15日提交申请表后于3月20日领取证书。', '提交申请表', '领取证书'],
    ['先于3月15日填写问卷，然后于3月18日交报告。', '填写问卷', '交报告'],
    ['请先上传摘要再提交论文。', '上传摘要', '提交论文'],
  ])('links two complete instructions with separate evidence in %s', (source, a, b) => {
    const result = parse(source)
    expect(result.titles).toEqual([a, b])
    const [first, second] = result.tasks
    expect(second.dependencyTempIds).toEqual([first.tempId])
    expect(first.dependencyTempIds).toEqual([])
    expect(second.description).toBe(source.slice(0, -1))
    expect(result.tasks.map(t => t.selected)).toEqual([true, true])
    expect(result.materials.every(m => m.relatedTaskTempIds.length === 1)).toBe(true)
  })
  it('does not move the second date to the first step, nor the first date to a later undated step', () => {
    const result = parse('请于3月15日提交申请表后于3月20日领取证书。')
    expect(result.timePoints.map(p => [p.normalizedValue, p.relatedTaskTempIds])).toEqual([
      ['2026-03-15', ['task-1']], ['2026-03-20', ['task-2']],
    ])
    const secondOnly = parse('先提交申请表后于3月20日领取证书。')
    expect(secondOnly.timePoints.map(t => t.relatedTaskTempIds)).toEqual([['task-2']])
    const firstOnly = parse('请于3月15日填写报名表后上传成绩单。')
    expect(firstOnly.timePoints.map(t => t.relatedTaskTempIds)).toEqual([['task-1']])
  })
  it('retains the order through three steps without creating a third task level', () => {
    const r = parse('先下载申请表再填写申请表后上传扫描件。')
    expect(r.titles).toEqual(['下载申请表', '填写申请表', '上传扫描件'])
    expect(r.tasks.map(t => t.dependencyTempIds)).toEqual([[], ['task-1'], ['task-2']])
    expect(r.tasks.every(t => !t.parentTempId)).toBe(true)
  })
  it.each([
    '审核通过后再领取证书。', '学院审核通过后，请于3月20日领取证书。', '收到录取通知后再领取证书。',
    '待复审通过后，请领取证书。', '经学院批准后再领取证书。', '收到回复后，领取证书。',
  ])('requires eligibility review instead of assigning the outcome in %s', source => {
    const result = parse(source)
    expect(result.titles).toEqual(['领取证书'])
    expect(result.tasks[0].selected).toBe(false)
    expect(result.tasks[0].description).toBe(source.slice(0, -1))
  })
  it('separates a previous deadline from a contingent follow-up', () => {
    const r = parse('请于3月20日17点前提交申请表，审核通过后再领取证书。')
    expect(r.titles).toEqual(['提交申请表', '领取证书'])
    expect(r.tasks.map(t => t.selected)).toEqual([true, false])
    expect(r.tasks[1].timePointTempIds).toEqual([])
    expect(r.tasks[1].dependencyTempIds).toEqual([])
  })
  it('keeps meeting context through an explicit packing reminder', () => {
    const r = parse('3月15日参加说明会，记得带签到表，会上说明工作进展。')
    expect(r.titles).toEqual(['带签到表', '说明工作进展'])
    expect(r.materials.map(m => m.name)).toEqual(['签到表'])
    expect(r.events).toHaveLength(1)
  })
  it('keeps an explicit delivery out of an approval clause', () => {
    const r = parse('资料审核通过后请于4月8日前提交申请表。')
    expect(r.titles).toEqual(['提交申请表'])
    expect(r.tasks[0].selected).toBe(false)
    expect(r.timePoints[0]?.normalizedValue).toBe('2026-04-08')
  })
  it('preserves the intended object after a form-filling prerequisite', () => {
    const r = parse('请先下载申请表，填写完成后提交申请表。')
    expect(r.titles).toEqual(['下载申请表', '提交申请表'])
    expect(r.tasks[1].description).toContain('填写完成后')
    expect(r.materials.every(m => m.name === '申请表')).toBe(true)
  })
  it('treats a preceding milestone as context, not the action', () => {
    const r = parse('报名前请先联系导师，收到回复后再提交报名表。')
    expect(r.titles).toEqual(['联系导师', '提交报名表'])
    expect(r.tasks.map(t => t.selected)).toEqual([true, false])
  })
  it('keeps the document name separate from the availability of a progress query', () => {
    const r = parse('提交申请表后即可查询审核进度。')
    expect(r.titles).toEqual(['提交申请表'])
    expect(r.tasks[0].selected).toBe(false)
    expect(r.materials.map(m => m.name)).toEqual(['申请表'])
  })
  it('does not convert a registration condition into a new registration', () => {
    const r = parse('报名后请于4月10日参加交流会。')
    expect(r.titles).toEqual([])
    expect(r.events).toMatchObject([{ title: '参加交流会', selected: false }])
  })
  it.each(['摘要', '会议纪要', '使用须知', '课程提要', '研究纲要'])('keeps the object intact in %s', name => {
    const r = parse('请于3月20日前上传' + name + '。')
    expect(r.titles).toEqual(['上传' + name])
  })
  it.each([
    ['请提交申请表和成绩单。', ['提交申请表和成绩单']],
    ['请上传售后服务报告。', ['上传售后服务报告']],
    ['请提交考后总结。', ['提交考后总结']],
    ['请上传报名表，领取证书。', ['上传报名表', '领取证书']],
    ['请提交申请表并上传成绩单。', ['提交申请表', '上传成绩单']],
    ['请确认已提交的申请表。', ['确认已提交的申请表']],
    ['请先提交申请表。再领取证书。', ['提交申请表', '领取证书']],
  ] as const)('does not fabricate ordering for %s', (source, titles) => {
    const r = parse(source)
    expect(r.titles).toEqual(titles)
    expect(r.tasks.every(t => !t.dependencyTempIds.length)).toBe(true)
  })
})
