import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewFacts'
import { isRecognitionResult } from './schema'

function read(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名材料要求', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(e => content.includes(e.quote))).toBe(true)
  return { ...result, tasks: tasksOf(result) }
}

const start = '请于4月7日前填写报名表，'
const sign = '4月9日前交导师签字'
const end = '，4月12日10点前交到院办'

describe('送交老师签字和本人签字是不同的步骤', () => {
  for (const role of ['导师', '老师', '指导教师']) {
    it.each(['交', '交给', '交由', '送', '送交', '送给', '把报名表交给', '将报名表交', '请将报名表送交', '找', '去找', '联系'])(
      '4月9日截止的是学生的送签或联系动作 %s' + role, word => {
        const part = word + role + '签字'
        const r = read(start + '4月9日前' + part + end + '。')
        const verb = '请' + role + '签署'
        const title = /找|联系/u.test(word) ? verb + '报名表' : '将报名表交' + role + '签字'
        expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', title, '交报名表'])
        expect(r.tasks[1]).toMatchObject({ selected: true, inferenceLevel: 'explicit', actionVerb: verb, actionObject: '报名表' })
        expect(r.tasks.map(t => t.dependencyTempIds)).toEqual([[], [r.tasks[0].tempId], [r.tasks[1].tempId]])
        expect(r.materials.map(m => m.name)).toEqual(['报名表', '报名表', '报名表'])
        expect(r.materials.map(m => m.submissionChannel)).toEqual([null, null, '院办'])
        expect(r.timePoints.map(p => p.type)).toEqual(['task_deadline', 'task_deadline', 'submission_deadline'])
        expect(r.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-07', '2026-04-09', '2026-04-12T10:00:00+08:00'])
        expect(r.evidence.some(e => r.tasks[1].evidenceIds.includes(e.id) && e.quote.includes(part) && e.quote.includes('报名表'))).toBe(true)
      })
  }
  it.each(['无需本人签字', '无需导师签字', '报名表不必交导师签字', '不再送交导师签字', '无需老师签字'])('两人签名分别免除 %s', part => {
    const r = read(start + '4月8日前本人签字，' + sign + end + '，' + part + '。')
    expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', '签署报名表', '将报名表交导师签字', '交报名表'])
    const waived = part.includes('本人') ? 1 : part.includes('导师') ? 2 : -1
    let previous: string | undefined
    r.tasks.forEach((task, i) => {
      expect(task.selected).toBe(i !== waived)
      expect(r.timePoints[i].selected).toBe(i !== waived)
      expect(r.materials[i].selected).toBe(i !== waived)
      if (i !== waived) {
        expect(task.dependencyTempIds).toEqual(previous ? [previous] : [])
        previous = task.tempId
      }
    })
  })
  it('连续打印、本人签字和送签后，格式和附件归最终交件', () => {
    const r = read(start + '4月8日前打印，4月9日前签字，4月10日前送导师签字' + end + '。报名表格式为PDF。报名表须附成绩单。')
    expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', '打印报名表', '签署报名表', '将报名表交导师签字', '交报名表'])
    expect(r.tasks.slice(1).every((t, i) => t.dependencyTempIds.join() === r.tasks[i].tempId)).toBe(true)
    expect(r.materials.at(-2)).toMatchObject({ name: '报名表', formatRequirements: ['PDF'], submissionChannel: '院办' })
    expect(r.materials.at(-1)).toMatchObject({ name: '成绩单', relatedTaskTempIds: [r.tasks[4].tempId] })
  })
  it('交件改期不能改写送签，整组取消没有默认安排', () => {
    const notice = start + sign + end
    const late = read(notice + '，现改为4月15日前。')
    expect(late.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-07', '2026-04-09', '2026-04-15'])
    const early = read(notice + '，现改为4月8日前。')
    expect(early.tasks.map(t => t.selected)).toEqual([true, true, false])
    const cancelled = read(notice + '。以上均取消。')
    expect(cancelled.tasks.some(t => t.selected)).toBe(false)
    expect(cancelled.materials.some(t => t.selected)).toBe(false)
    expect(cancelled.timePoints.some(t => t.selected)).toBe(false)
  })
  it.each(['导师签字', '由导师签字', '导师统一签字', '班长交导师签字', '交导师签字吗？', '交导师签字页',
    '交导师签字后的申请表', '由班长送交导师签字', '无需交导师签字', '报名表无需交导师签字', '可交导师签字',
    '把申请表交给导师签字', '送导师签字后的扫描件', '请确认是否交导师签字'])('不错误指派送签 %s', part => {
    const r = read(start + '4月9日前' + part + end + '。')
    expect(r.tasks.some(t => t.selected && t.actionObject === '报名表' && t.actionVerb === '请导师签署')).toBe(false)
    expect(r.tasks.some(t => t.selected && /^(?:交|送交|交给)导师签字$/u.test(t.title))).toBe(false)
  })
  it.each(['4月7日前填写报名表。', '4月7日前填写报名表和申请表，', '4月7日前填写报名表，另有通知，'])('不跨对象或跨句 %s', head => {
    const r = read(head + sign + end + '。')
    expect(r.tasks.some(t => t.selected && t.actionVerb === '请导师签署')).toBe(false)
  })
  it.each(['可交', '可以送交', '建议交给', '自愿找'])('可选的送签不拦住交件 %s', verb => {
    const r = read(start + '4月9日前' + verb + '导师签字' + end + '。')
    expect(r.tasks.map(t => t.selected)).toEqual([true, false, true])
    expect(r.tasks[1]).toMatchObject({ actionObject: '报名表', actionVerb: '请导师签署', inferenceLevel: 'optional_suggestion' })
    expect(r.tasks[2]).toMatchObject({ title: '交报名表', dependencyTempIds: [r.tasks[0].tempId] })
    expect(r.materials.map(m => m.selected)).toEqual([true, false, true])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07', '2026-04-09', '2026-04-12T10:00:00+08:00'])
  })
  it.each(['交导师签字页', '交导师签字后的申请表'])('提交的是带签名的文件 %s', body => {
    const r = read(start + '4月9日前' + body + '。')
    expect(r.tasks[1]).toMatchObject({ actionObject: body.slice(1), selected: true, dependencyTempIds: [] })
  })
  it.each(['可交', '建议交给', '自愿找'])('可选的送签保留整组证据和后续附件 %s', verb => {
    const prefix = start + '4月9日前' + verb + '导师签字' + end
    const r = read(prefix + '。报名表须附成绩单。')
    expect(r.materials.at(-1)).toMatchObject({ name: '成绩单', selected: true, relatedTaskTempIds: [r.tasks[2].tempId] })
    expect(r.tasks[2].dependencyTempIds).toEqual([r.tasks[0].tempId])
    const cancelled = read(prefix + '。以上均取消。')
    expect(cancelled.tasks.some(t => t.selected)).toBe(false)
    expect(cancelled.timePoints.some(t => t.selected)).toBe(false)
    expect(cancelled.materials.some(t => t.selected)).toBe(false)
  })
})
