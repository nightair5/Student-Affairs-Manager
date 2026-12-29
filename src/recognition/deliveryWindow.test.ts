import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { isRecognitionResult } from './schema'
import { tasksOf } from './reviewSelection'

function parse(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知', timezone: 'Asia/Shanghai',
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  return { ...result, tasks: tasksOf(result) }
}

describe('delivery windows with an explicit instruction', () => {
  it.each([
    '本次课程作业的受理截止时刻为4月10日18点，须交压缩包、说明文档。',
    '课程作业提交截止时间为4月10日18点，请提交压缩包与说明文档。',
    '作业接收截止时间为4月10日18点，须交压缩包和说明文档。',
    '小组作业受理截止为4月10日18点，请上传压缩包及说明文档。',
    '课程作业接收窗口于4月10日18点关闭，请递交压缩包、说明文档。',
    '课程作业的提交期限为4月10日18点， 请上交压缩包、说明文档。',
    '作品收件截止时间为4月10日18点，须提交压缩包、说明文档。',
  ])('links the clock, concrete files and quoted heading in %s', source => {
    const r = parse(source)
    expect(r.tasks).toHaveLength(1)
    const [task] = r.tasks
    expect(task.actionObject).toMatch(/^压缩包[、和及与]说明文档$/u)
    expect(task.selected).toBe(true)
    expect(task.inferenceLevel).toBe('explicit')
    expect(r.materials.map(m => m.name)).toEqual(['压缩包', '说明文档'])
    expect(r.timePoints).toHaveLength(1)
    const [point] = r.timePoints
    expect(point.normalizedValue).toBe('2026-04-10T18:00:00+08:00')
    expect(point.relatedTaskTempIds).toEqual([task.tempId])
    expect(task.timePointTempIds).toEqual([point.tempId])
    const quotes = r.evidence.filter(e => task.evidenceIds.includes(e.id)).map(e => e.quote)
    expect(quotes).toContain(source.slice(0, -1))
  })
  it.each([
    ['本次课程作业的受理截止时刻为4月10日18点。', '课程作业'],
    ['实验作业接收截止时间为4月10日18点。', '实验作业'],
    ['课程作业提交截止时间为4月10日18点。', '课程作业'],
    ['作品收件截止时间为4月10日18点。', '作品'],
    ['课堂作业的提交期限为4月10日18点。', '课堂作业'],
  ])('does not present a window label as the object in %s', (source, object) => {
    const r = parse(source)
    expect(r.tasks.map(t => [t.title, t.selected])).toEqual([['提交' + object, false]])
    expect(r.timePoints[0].relatedTaskTempIds).toEqual([r.tasks[0].tempId])
    expect(r.materials.every(m => m.name === object)).toBe(true)
  })
  it.each([
    ['摄影作业', '压缩包', '提交'],
    ['实验作业', '压缩包和说明文档', '上传'],
    ['动画作品', '源文件和说明文档', '递交'],
    ['毕业作品', '电子稿和压缩包', '交'],
  ])('retains the assignment name when only generic file labels identify %s', (subject, list, verb) => {
    const r = parse(subject + '的接收截止时间为4月10日18点，请' + verb + list + '。')
    expect(r.tasks).toHaveLength(1)
    expect(r.tasks[0].title).toContain(subject)
    expect(r.tasks[0].title).toContain(list)
    expect(r.tasks[0].actionObject).toBe(list)
    expect(r.materials.map(m => m.name)).toEqual(list.split('和'))
  })
  it.each(['请通过教学平台上传源代码和说明文档', '请提交源代码与说明文档，提交渠道为教学平台'])('keeps the channel for %s', request => {
    const r = parse('编程作业的受理截止时间为4月10日17点，' + request + '。')
    expect(r.tasks).toHaveLength(1)
    expect(r.materials.map(m => [m.name, m.submissionChannel])).toEqual([['源代码', '教学平台'], ['说明文档', '教学平台']])
    expect(r.tasks[0].timePointTempIds).toHaveLength(1)
  })
  it('only carries the first date to the immediately following action', () => {
    const r = parse('课程作业的受理截止日期为4月10日，请交草稿，另于4月12日提交终稿。')
    expect(r.tasks.map(t => t.actionObject)).toEqual(['草稿', '终稿'])
    expect(r.tasks.map(t => t.timePointTempIds)).toEqual(r.timePoints.map(p => [p.tempId]))
    expect(r.timePoints.map(p => p.rawText)).toEqual(['4月10日', '4月12日'])
  })
  it.each([
    '请于4月10日提交申请表，须交压缩包和说明文档。',
    '报告受理截止时间为4月10日，请上传源代码和说明文档。',
    '作业受理截止为4月10日，请于4月12日上传草稿。',
    '作业受理截止为4月10日，另请提交授权书。',
    '作业受理截止为4月10日，申请报销的同学请提交票据。',
    '作业受理截止为4月10日，已报名的同学，须交申请表。',
    '作业受理截止为4月10日。须交压缩包、说明文档。',
    '作业受理截止为4月10日；请上传成绩单。',
    '作业受理截止为4月10日，通知仅供参考，请上传成绩单。',
    '作业受理截止为4月10日，请填写申请表。',
    '作业受理截止为4月10日，请参加答辩。',
    '作业受理截止为4月10日，请上传报名表，提交渠道为教务系统。',
  ])('does not absorb a second unrelated requirement in %s', source => {
    const r = parse(source)
    expect(r.tasks.length + r.events.length).toBeGreaterThanOrEqual(2)
    expect(r.timePoints[0].relatedTaskTempIds).toEqual([r.tasks[0].tempId])
    expect(r.tasks.slice(1).every(t => !t.timePointTempIds.includes(r.timePoints[0].tempId))).toBe(true)
  })
  it.each([
    '作业受理截止为4月10日，无需提交纸质稿。',
    '作业受理截止为4月10日，学院将统一审核。',
    '作业受理截止为4月10日，已提交压缩包和说明文档。',
  ])('never promotes an inferred deadline to a checked action in %s', source => {
    const r = parse(source)
    expect(r.tasks.map(t => t.selected)).toEqual([false])
  })
})
