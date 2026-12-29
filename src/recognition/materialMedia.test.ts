import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function parse(content: string) {
  const r = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名材料通知', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(r)).toBe(true)
  expect(r.evidence.every(e => content.includes(e.quote))).toBe(true)
  return { ...r, tasks: tasksOf(r) }
}

describe('同一份材料的纸质和电子要求', () => {
  it.each([
    ['纸质版和电子版报名表', '报名表', '纸质版和电子版'],
    ['电子版及纸质版的申请书', '申请书', '电子版及纸质版'],
    ['纸质版或电子版的申请书', '申请书', '纸质版或电子版'],
    ['课程心得的电子版及纸质版', '课程心得', '电子版及纸质版'],
    ['调研报告纸质版和电子版', '调研报告', '纸质版和电子版'],
    ['报名表（纸质版和电子版）', '报名表', '纸质版和电子版'],
    ['实习总结（电子版和纸质版各一份）', '实习总结', '电子版和纸质版各一份'],
    ['成绩单(纸质版、电子版任选其一)', '成绩单', '纸质版、电子版任选其一'],
    ['成绩单（纸质版、电子版，任选其一）', '成绩单', '纸质版、电子版，任选其一'],
    ['研究计划（电子版 或 纸质版）', '研究计划', '电子版 或 纸质版'],
    ['申请书，纸质版和电子版各一份', '申请书', '纸质版和电子版各一份'],
    ['课程报告，电子版和纸质版二选一', '课程报告', '电子版和纸质版二选一'],
    ['报名表，纸质版与电子版', '报名表', '纸质版与电子版'],
  ])('保留完整且有依据的单组要求 %s', (object, name, phrase) => {
    const r = parse('请于4月7日17点前提交' + object + '。')
    expect(r.tasks).toHaveLength(1)
    expect(r.events).toHaveLength(0)
    expect(r.tasks[0]).toMatchObject({ selected: true, inferenceLevel: 'explicit' })
    expect(r.materials).toHaveLength(1)
    const [file] = r.materials
    expect(file).toMatchObject({ name, formatRequirements: [phrase], quantity: null, required: true,
      selected: true, relatedTaskTempIds: [r.tasks[0].tempId] })
    const quotes = r.evidence.filter(e => file.evidenceIds.includes(e.id)).map(e => e.quote)
    expect(quotes.some(q => q.includes(phrase))).toBe(true)
    expect(quotes.some(q => q.includes(name))).toBe(true)
    expect(r.timePoints).toMatchObject([{ selected: true, normalizedValue: '2026-04-07T17:00:00+08:00',
      relatedMaterialTempIds: [file.tempId] }])
    expect(r.ambiguities.some(a => a.field === '材料选择')).toBe(false)
  })
  it.each(['申请书纸质版和电子版', '电子版和纸质版申请书', '申请书（纸质版或电子版）'])('同名日期只绑定这份材料 %s', text => {
    const r = parse('请提交' + text + '，申请书4月7日前。')
    expect(r.tasks).toHaveLength(1)
    expect(r.materials.map(m => m.name)).toEqual(['申请书'])
    expect(r.timePoints).toMatchObject([{ normalizedValue: '2026-04-07', selected: true, relatedMaterialTempIds: [r.materials[0].tempId] }])
  })
  it('不会把两份文件中的不同载体合并', () => {
    const r = parse('请提交纸质版报名表和电子版成绩单。')
    expect(r.materials.map(m => m.name)).toEqual(['纸质版报名表', '电子版成绩单'])
  })
  it('同名但有不同时间动作时保留两个任务', () => {
    const r = parse('请于4月7日前提交纸质版报名表，4月20日前上传电子版报名表。')
    expect(r.tasks.map(t => t.title)).toEqual(['提交纸质版报名表', '上传电子版报名表'])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07', '2026-04-20'])
  })
  it.each(['报名表和成绩单，纸质版和电子版各一份', '报名表。电子版与纸质版各一份', '报名表，电子版和纸质版？',
    '报名表，纸质版和电子版无需提交', '报名表，纸质版和电子版各一份，改为仅纸质版', '报名表，若入选需纸质版和电子版',
    '报名表，纸质版和纸质版', '报名表，电子版或者纸质版草稿', '报名表，成绩单需纸质版和电子版',
    '纸质版与电子版报名表及成绩单', '报名表（电子版与纸质版', '报名表，电子版和纸质版各两份吗'])('不将歧义要求认作明确的同一组 %s', object => {
    const r = parse('请提交' + object + '。')
    expect(r.materials.some(m => m.quantity !== null || m.formatRequirements.some(f => f.includes('版')))).toBe(false)
  })
  it.each(['可自愿提交', '如入围，请提交', '无需提交', '班长负责提交'])('不代替用户决定适用性 %s', phrase => {
    const r = parse(phrase + '纸质版和电子版报名表。')
    expect(r.tasks.some(t => t.selected)).toBe(false)
    expect(r.materials.some(m => m.selected)).toBe(false)
  })
})

describe('补在成对载体之后的选择和更正', () => {
  it.each(['请提交纸质版和电子版的报名表，二选一。', '请提交报名表，纸质版和电子版，任选其一。',
    '请提交报名表（电子版与纸质版），任选一种。'])('不丢失最后的选择范围 %s', text => {
    const r = parse(text)
    expect(r.materials).toHaveLength(1)
    const [file] = r.materials
    expect(file).toMatchObject({ name: '报名表', required: true, selected: true, quantity: null })
    expect(file.formatRequirements).toHaveLength(1)
    const [wording] = file.formatRequirements
    expect(wording).toMatch(/二选一|任选其一|任选一种/u)
    expect(wording).toContain('电子版')
    expect(wording).toContain('纸质版')
    expect(r.evidence.some(e => file.evidenceIds.includes(e.id) && e.quote.includes(wording))).toBe(true)
  })
  it.each(['请提交报名表（电子版与纸质版），改为仅电子版。', '请提交纸质版和电子版报名表，纸质版免交。',
    '请提交纸质版和电子版的报名表。更正：只交电子版。', '请提交报名表，纸质版和电子版各一份，改为仅纸质版。'])('冲突有原文，旧要求不得预选 %s', text => {
    const r = parse(text)
    expect(r.materials.some(m => m.selected && m.formatRequirements.some(w => w.includes('版')))).toBe(false)
    expect(r.tasks.some(t => t.selected && t.title.includes('纸质版') && t.title.includes('电子版'))).toBe(false)
    expect(r.ambiguities.some(a => a.field === '提交要求' && a.evidenceIds.some(id =>
      r.evidence.some(e => e.id === id && /免交|改为|只交/u.test(e.quote))))).toBe(true)
  })
  it.each(['（纸质版和电子版）报名表', '(纸质版和电子版)的报名表'])('括号前置 %s', object => {
    const r = parse('请提交' + object + '。')
    expect(r.materials).toMatchObject([{ name: '报名表', formatRequirements: ['纸质版和电子版'] }])
  })
})
