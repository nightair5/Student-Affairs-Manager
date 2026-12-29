import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewFacts'
import { isRecognitionResult } from './schema'

function parse(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名填表通知', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(e => content.includes(e.quote))).toBe(true)
  const tasks = tasksOf(result)
  return { ...result, tasks, titles: tasks.map(t => t.title) }
}

const prompt = '请于4月7日前填写，4月9日17点前提交报名表'
describe('交件字段与前一步共用表单', () => {
  it.each([
    ['命名为姓名加学号', '', '姓名加学号'],
    ['命名格式为学号加姓名', '', '学号加姓名'],
    ['文件名：姓名和学号', '', '姓名和学号'],
    ['文件命名格式：院系_学号', '', '院系_学号'],
    ['格式为PDF', 'PDF', ''],
    ['文件格式：DOCX', 'DOCX', ''],
    ['报名表格式为PDF', 'PDF', ''],
    ['报名表命名为学号加姓名', '', '学号加姓名'],
    ['格式为PDF，命名为学号加姓名', 'PDF', '学号加姓名'],
    ['命名为学号加姓名，格式为PDF', 'PDF', '学号加姓名'],
    ['须为PDF格式', '须为PDF格式', ''],
  ])('保留两步，提交规格不写入填写任务 %s', (suffix, format, naming) => {
    const r = parse(prompt + '，' + suffix + '。')
    expect(r.titles).toEqual(['填写报名表', '提交报名表'])
    expect(r.tasks[1].dependencyTempIds).toEqual([r.tasks[0].tempId])
    expect(r.materials).toMatchObject([
      { name: '报名表', formatRequirements: [], namingRequirements: [], relatedTaskTempIds: [r.tasks[0].tempId] },
      { name: '报名表', formatRequirements: format ? [format] : [], namingRequirements: naming ? [naming] : [],
        relatedTaskTempIds: [r.tasks[1].tempId] },
    ])
    const quotes = r.evidence.filter(e => r.materials[1].evidenceIds.includes(e.id)).map(e => e.quote)
    for (const field of suffix.split('，')) expect(quotes).toContain(field)
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07', '2026-04-09T17:00:00+08:00'])
    expect(r.ambiguities.filter(a => a.field === '材料归属')).toEqual([])
  })
  it.each(['另附', '须附', '随表附', '并附', '请附', '附上'])('只给交件增加附件 %s', prefix => {
    const r = parse(prompt + '，' + prefix + '成绩单。')
    expect(r.titles).toEqual(['填写报名表', '提交报名表'])
    expect(r.materials.map(m => m.name)).toEqual(['报名表', '报名表', '成绩单'])
    expect(r.materials[2]).toMatchObject({ required: true, selected: true, relatedTaskTempIds: [r.tasks[1].tempId] })
    expect(r.timePoints[0].relatedMaterialTempIds).toEqual([r.materials[0].tempId])
    expect(r.timePoints[1].relatedMaterialTempIds).toEqual(r.materials.slice(1).map(m => m.tempId))
  })
  it('交件数量写在逗号后', () => {
    const r = parse(prompt + '，一式两份。')
    expect(r.titles).toEqual(['填写报名表', '提交报名表'])
    expect(r.materials.map(m => m.quantity)).toEqual([null, 2])
  })
  it.each(['格式为PDF。以上由班长负责', '另附成绩单。以上无需学生操作', '命名为姓名。以上均取消',
    '格式为PDF，报名表无需提交', '命名为学号，格式为PDF。以上时间暂定', '另附成绩单，改为4月10日前'])('更正或代办不得被后置属性截断 %s', suffix => {
    const r = parse(prompt + '，' + suffix + '。')
    expect(r.tasks.some(t => t.selected)).toBe(false)
    expect(r.timePoints.some(p => p.selected)).toBe(false)
    expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })
  it.each(['照片不必交', '取消会议', '报名表和申请表任选其一', '请注意通知', '另有说明', '并附带条件', '并附上链接说明？'])('不将无关尾句变成共用表单的证据 %s', suffix => {
    const r = parse(prompt + '，' + suffix + '。')
    expect(r.tasks.some(t => t.actionVerb === '填写')).toBe(false)
  })
  it('在普通任务中也不把命名条件归到文件格式下', () => {
    const r = parse('请于4月9日前提交课程报告，格式为PDF，命名为学号加姓名。')
    expect(r.materials).toMatchObject([{ name: '课程报告', formatRequirements: ['PDF'], namingRequirements: ['学号加姓名'] }])
  })
})

describe('补充材料的提问与真实要求', () => {
  it.each(['格式为PDF？', '命名为个人姓名吗？', '须附成绩单？', '并附上链接说明？', '请附授权书吗？',
    '报名表格式为PDF？', '报名表命名为姓名吗？', '报名表须附成绩单？', '文件命名格式为学号吗'])('不把提问当成要求 %s', suffix => {
    const r = parse('请于4月7日前提交报名表，' + suffix)
    expect(r.titles).toEqual(['提交报名表'])
    expect(r.materials).toMatchObject([{ name: '报名表', required: true, formatRequirements: [], namingRequirements: [] }])
    expect(r.ambiguities.some(a => a.field === '提交要求' && a.evidenceIds.some(id =>
      r.evidence.some(e => e.id === id && e.quote.includes(suffix))))).toBe(true)
  })
  it.each(['附带条件', '附带条件如下', '并附带条件', '另附要求如下'])('说明性短语不充当附件 %s', clause => {
    expect(parse('请提交报名表，' + clause + '。').materials.map(m => m.name)).toEqual(['报名表'])
  })
  it('一个后置规格和两份独立附件均属于交件', () => {
    const r = parse(prompt + '，文件名为学号加姓名，另附成绩单和身份证复印件。')
    expect(r.titles).toEqual(['填写报名表', '提交报名表'])
    expect(r.materials.map(m => m.name)).toEqual(['报名表', '报名表', '成绩单', '身份证复印件'])
    expect(r.materials.map(m => m.namingRequirements)).toEqual([[], ['学号加姓名'], [], []])
    expect(r.tasks.map(t => t.materialTempIds.length)).toEqual([1, 3])
  })
})
