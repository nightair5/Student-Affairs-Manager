import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function read(content: string) {
  const recognition = buildLocalRecognition({ content, sourceType: 'text', sourceTitle: '匿名材料通知',
    projects: [], timezone: 'Asia/Shanghai', referenceTime: new Date('2026-03-08T08:00:00+08:00') })
  expect(isRecognitionResult(recognition)).toBe(true)
  for (const material of recognition.materials) {
    if (!material.submissionChannel) continue
    const quotes = recognition.evidence.filter(e => material.evidenceIds.includes(e.id)).map(e => e.quote)
    expect(quotes.every(quote => content.includes(quote))).toBe(true)
    expect(quotes.some(q => q.includes(material.submissionChannel!))).toBe(true)
  }
  return { selected: tasksOf(recognition).map(t => t.selected), notes: recognition.ambiguities, titles: tasksOf(recognition).map(t => t.title),
    materials: recognition.materials.map(m => [m.name, m.submissionChannel]), points: recognition.timePoints }
}

describe('literal delivery routes scoped to individual documents', () => {
  it.each([
    ['请于4月8日17点前提交报名表至学院邮箱。', '提交报名表', '报名表', '学院邮箱'],
    ['请于4月8日17点前通过教务系统提交报名表。', '提交报名表', '报名表', '教务系统'],
    ['请将成绩单发送到指定邮箱。', '发送成绩单', '成绩单', '指定邮箱'],
    ['请将成绩单发至指定邮箱。', '发送成绩单', '成绩单', '指定邮箱'],
    ['请于4月8日17点前将报名表上传至教务系统。', '上传报名表', '报名表', '教务系统'],
    ['请把授权书交到学院办公室。', '提交授权书', '授权书', '学院办公室'],
    ['请把申请表交至教务处。', '提交申请表', '申请表', '教务处'],
    ['请通过报名系统上传申请表。', '上传申请表', '申请表', '报名系统'],
    ['请在教学平台上上传作业。', '上传作业', '作业', '教学平台'],
    ['请提交报名表，提交渠道是教务系统。', '提交报名表', '报名表', '教务系统'],
    ['请提交报名表，提交地点：综合楼 A203 室。', '提交报名表', '报名表', '综合楼 A203 室'],
    ['请提交报名表，提交方式：学院网站。', '提交报名表', '报名表', '学院网站'],
  ])('binds only the quoted destination for %s', (source, title, name, channel) => {
    const result = read(source)
    expect(result.titles).toEqual([title])
    expect(result.materials).toEqual([[name, channel]])
  })
  it('keeps dates and destinations on their respective tasks', () => {
    const r = read('请于4月8日17点前将申请表上传至教务系统并于4月9日12点前将授权书交到学生中心 203 室。')
    expect(r.titles).toEqual(['上传申请表', '提交授权书'])
    expect(r.materials).toEqual([['申请表', '教务系统'], ['授权书', '学生中心 203 室']])
    expect(r.points.map(p => [p.rawText, p.relatedTaskTempIds])).toEqual([['4月8日17点前', ['task-1']], ['4月9日12点前', ['task-2']]])
  })
  it('keeps distinct routes for same-name materials', () => {
    const r = read('请在学院网站上传报名表，请将报名表交到学院办公室。')
    expect(r.materials).toEqual([['报名表', '学院网站'], ['报名表', '学院办公室']])
  })
  it('uses the same channel for two objects of one governing verb', () => {
    const r = read('请将申请表和证明材料提交至学院邮箱。')
    expect(r.materials).toEqual([['申请表', '学院邮箱'], ['证明材料', '学院邮箱']])
  })
  it('distinguishes an attached material from a second submission with its own destination', () => {
    const r = read('请在教务系统中提交申请表并附上成绩单。另将授权书交至学院办公室。')
    expect(r.materials).toEqual([['申请表', '教务系统'], ['成绩单', '教务系统'], ['授权书', '学院办公室']])
  })
  it.each([
    '请于4月8日17点前提交报名表。', '请提交报名表，联系地址：学院办公室。', '请提交报名表。提交地点：教务处。',
    '请提交报名表，提交方式另行通知。', '请提交报名表，学院将通过教务系统统一审核。',
    '请提交报名表，联系人在综合楼 A203 室。', '请提交报名表，提交渠道：学院网站或教务系统。',
    '请提交报名表，提交渠道：不要使用教务系统。', '请提交报名表，提交渠道：待确认。',
  ])('does not turn a separate, ambiguous or missing route into a fact in %s', source => {
    const r = read(source)
    expect(r.titles).toEqual(['提交报名表'])
    expect(r.materials).toEqual([['报名表', null]])
  })
  it.each([
    ['通过学院邮箱发送报名表，提交渠道改为教务系统。', '教务系统'],
    ['请于4月8日17点前将报名表提交至学院邮箱，现改为教务系统。', '教务系统'],
    ['请在教务系统提交报名表，提交渠道另行通知。', null],
    ['请在教务系统提交报名表，提交方式改为线下递交。', null],
  ] as const)('never presents a superseded route as current in %s', (source, channel) => {
    const r = read(source)
    expect(r.materials).toEqual([['报名表', channel]])
    expect(r.titles).toHaveLength(1)
  })
  it.each([
    '请将申请表发送至学院邮箱或通过报名系统上传。',
    '请将申请表提交至院办窗口或教务处。',
    '请通过教务系统或学院网站提交申请表。',
    '请上传申请表至学院邮箱或教学平台。',
  ])('does not silently choose a channel for %s', source => {
    const r = read(source)
    expect(r.materials).toEqual([['申请表', null]])
    expect(r.titles).toHaveLength(1)
    expect(r.titles[0]).toMatch(/^(?:上传|提交|发送)申请表$/)
    expect(r.notes.some(n => n.field === '提交渠道' && n.message.includes('核对'))).toBe(true)
  })
  it.each([
    ['请在3月20日前通过学生事务平台提交申请表。', '学生事务平台'],
    ['请在3月20日前在理科楼301室提交申请表。', '理科楼301室'],
    ['请于3月20日前提交申请表，提交地点：文科楼201室，现改为理科楼301室。', '理科楼301室'],
    ['请于3月20日前提交申请表，提交地点：文科楼201室， 提交地点改为理科楼301室。', '理科楼301室'],
  ])('keeps only the active location and never includes dates in %s', (source, route) => {
    const r = read(source)
    expect(r.materials).toEqual([['申请表', route]])
    expect(r.points.map(p => p.rawText)).toEqual(['3月20日前'])
  })
  it.each(['提交至理科楼301室', '在理科楼301室提交', '提交申请表至理科楼301室'])('revises the deadline and route together for %s', tail => {
    const r = read('请于3月20日前提交申请表至文科楼201室，现改为3月25日前' + tail + '。')
    expect(r.titles).toEqual(['提交申请表'])
    expect(r.materials).toEqual([['申请表', '理科楼301室']])
    expect(r.points.map(p => p.rawText)).toEqual(['3月25日前'])
    expect(r.notes.some(n => n.field === '原截止时间')).toBe(true)
  })
  it('keeps a different application separate from a location update', () => {
    const r = read('请于3月20日前提交申请表至文科楼201室，另于3月25日前提交报告至理科楼301室。')
    expect(r.materials).toEqual([['申请表', '文科楼201室'], ['报告', '理科楼301室']])
  })
  it('keeps distinct mandatory destinations with the same object and date', () => {
    const r = read('请于3月20日前在甲平台提交申请表，并于3月20日前在乙平台提交申请表。')
    expect(r.materials).toEqual([['申请表', '甲平台'], ['申请表', '乙平台']])
    expect(r.selected).toEqual([true, true])
  })
  it('detects completion and a conditional resubmission even with channels', () => {
    const r = read('我已通过甲平台提交报告。未提交申请表的同学请于3月20日前通过乙平台补交。')
    expect(r.titles).toEqual(['补交申请表'])
    expect(r.materials).toEqual([['申请表', '乙平台']])
    expect(r.selected).toEqual([false])
  })
  it.each([
    '课程作业接收窗口于4月10日18点关闭，交付件为压缩包和说明文档。',
    '4月10日18点之后不再受理课程作业；压缩包与说明文档缺一不可。',
    '本次课程作业的受理截止时刻为4月10日18点，须交压缩包、说明文档。',
  ])('does not make the assignment heading a third document in %s', source => {
    const r = read(source)
    expect(r.materials).toEqual([['压缩包', null], ['说明文档', null]])
  })
  it('does not treat an unrelated date correction as a route change', () => {
    const r = read('请于4月8日17点前将报名表提交至学院邮箱，现改为4月10日18点。')
    expect(r.materials).toEqual([['报名表', '学院邮箱']])
    expect(r.points.map(p => p.rawText)).toEqual(['4月10日18点'])
  })
  it.each(['提交地点：教务处。', '提交方式：上传至教务系统。', '提交渠道：学院网站。', '请勿通过教务系统上传报名表。'])('never creates a task from a destination alone or a prohibition in %s', source => {
    const r = read(source)
    expect(r.titles).toEqual([])
    expect(r.materials).toEqual([])
  })
})
