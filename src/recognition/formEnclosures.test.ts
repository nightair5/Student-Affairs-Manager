import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewFacts'
import { isRecognitionResult } from './schema'

function parse(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名材料通知', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(e => content.includes(e.quote))).toBe(true)
  const tasks = tasksOf(result)
  return { ...result, tasks, titles: tasks.map(t => t.title) }
}

const form = '请于4月7日17点前提交报名表，提交渠道：学院办公室。'
const report = '请于4月9日12点前上传调研报告，提交渠道：教学平台。'
const condition = '使用校外数据的同学还要'
const extra = '随报名表附授权书'

describe('随表附件的归属和适用条件', () => {
  for (const word of ['随表附', '随表附上', '随报名表附', '随报名表一并附', '随报名表一并附上']) {
    const statement = condition + word + '授权书'
    it.each([
      form + report + statement, report + form + statement,
      statement + '。' + report + form, form + '4月9日参加说明会。' + statement,
      form + report + '使用校外数据的同学，' + word + '授权书',
    ])(word + ' 保留条件与正确的交件时间 %s', content => {
      const r = parse(content + '。')
      const owner = r.tasks.find(t => t.title === '提交报名表')!
      expect(owner.selected).toBe(true)
      const [file] = r.materials.filter(m => m.name === '授权书')
      expect(file).toMatchObject({ selected: false, required: false, relatedTaskTempIds: [owner.tempId], submissionChannel: '学院办公室' })
      expect(r.tasks.filter(t => t.materialTempIds.includes(file.tempId))).toEqual([owner])
      expect(r.timePoints.filter(t => t.relatedMaterialTempIds.includes(file.tempId)).map(t => t.normalizedValue))
        .toEqual(['2026-04-07T17:00:00+08:00'])
      const evidence = r.evidence.filter(e => file.evidenceIds.includes(e.id)).map(e => e.quote)
      expect(evidence.some(q => q.includes('使用校外数据') && q.includes(word + '授权书'))).toBe(true)
      expect(evidence.some(q => q.includes('调研报告'))).toBe(false)
      expect(r.tasks.some(t => t.title.includes('授权书') && !t.title.includes('报名表'))).toBe(false)
      expect(r.ambiguities.filter(a => a.field === '材料归属')).toEqual([])
    })
  }
  it.each(['申请表', '外出登记表', '推荐表', '实习鉴定表', '选课申请单', '调查问卷'])('明确表名不受其他文件干扰 %s', name => {
    const r = parse('请于4月7日前提交' + name + '。' + report + '请随' + name + '附成绩单。')
    const owner = r.tasks.find(t => t.actionObject === name)!
    expect(r.materials.find(m => m.name === '成绩单')).toMatchObject({
      relatedTaskTempIds: [owner.tempId], selected: true, required: true,
    })
  })
  it.each(['报名表', '表'])('按实际交件步骤附加，不给填写、打印或上传报告 %s', subject => {
    const r = parse('请于4月1日前填写报名表，4月2日前打印，4月3日前交到学院办公室。' + report + '随' + subject + '附成绩单。')
    const handIn = r.tasks.find(t => t.title === '交报名表')!
    expect(r.materials.filter(m => m.name === '成绩单')).toMatchObject([
      { relatedTaskTempIds: [handIn.tempId], submissionChannel: '学院办公室', selected: true },
    ])
    expect(r.tasks.filter(t => t.materialTempIds.length > 1)).toEqual([handIn])
  })
  it('单一填写任务仍可收到附件', () => {
    const r = parse('请填写报名表，随表附授权书。')
    expect(r.titles).toEqual(['填写报名表'])
    expect(r.materials.map(m => m.name)).toEqual(['报名表', '授权书'])
  })
  it('两个表单明确点名一个', () => {
    const r = parse(form + '4月10日前提交登记表。' + extra + '。')
    expect(r.materials.find(m => m.name === '授权书')?.relatedTaskTempIds).toEqual([r.tasks[0].tempId])
  })
  it.each([
    form + '4月10日前提交登记表。随表附授权书。',
    form + '4月10日前再次提交报名表。' + extra + '。',
    report + extra + '。', report + '随表附授权书。',
    form + '\n\n' + report + extra + '。',
    '初赛：请提交报名表。\n复赛：请提交调研报告。随报名表附授权书。',
  ])('多个可能归属或跨段只保留核对依据 %s', content => {
    const r = parse(content)
    expect(r.materials.some(m => m.name === '授权书')).toBe(false)
    expect(r.ambiguities.some(a => a.field === '材料归属' && a.evidenceIds.some(id =>
      r.evidence.some(e => e.id === id && e.quote.includes('授权书'))))).toBe(true)
  })
  it.each(['随表附授权书吗？', '随报名表附授权书？', '是否随报名表附授权书？'])('提问不当成要求 %s', line => {
    const r = parse(form + report + line)
    expect(r.materials.some(m => m.name.includes('授权书'))).toBe(false)
    expect(r.ambiguities.some(a => a.field === '提交要求' || a.field === '材料归属')).toBe(true)
  })
  it.each(['请勿随表附授权书。', '班长负责随报名表附授权书。', '无需随报名表附授权书。'])('不要求学生附带 %s', line => {
    const r = parse(form + report + line)
    expect(r.materials.filter(m => m.selected && m.name.includes('授权书'))).toEqual([])
  })
  it('任选仅约束所属表单的两份备选附件', () => {
    const r = parse(form + report + '请随报名表附授权书或承诺书。')
    expect(r.ambiguities.find(a => a.field === '材料选择')?.options).toEqual(['授权书', '承诺书'])
    for (const name of ['授权书', '承诺书']) {
      expect(r.materials.find(m => m.name === name)).toMatchObject({ selected: false, relatedTaskTempIds: [r.tasks[0].tempId] })
    }
    expect(r.materials.filter(m => m.selected).map(m => m.name)).toEqual(['报名表', '调研报告'])
  })
  it.each(['由学院随表附授权书。', '由指导教师随报名表附授权书。', '由班长随表附授权书。', '已经随表附授权书。',
    '授权书已随表附上。', '随表附件。', '随报名表附带条件。'])('非学生义务或不完整的材料名不产生附件 %s', suffix => {
    const r = parse(form + report + suffix)
    expect(r.materials.map(m => m.name)).toEqual(['报名表', '调研报告'])
  })
  it.each(['确认', '核对'])('要求学生%s时保留独立动作，不把问题变成必交材料', word => {
    const r = parse(form + report + '请' + word + '是否随表附授权书。')
    expect(r.materials.map(m => m.name)).toEqual(['报名表', '调研报告'])
    expect(r.titles).toContain(word + '是否随表附授权书')
  })
  it.each(['入围团队，随表附授权书', '报名者请随表附授权书', '如有需要，可随表附授权书', '已报名同学，随报名表附授权书'])('保留相邻的适用对象 %s', clause => {
    const r = parse(form + report + clause + '。')
    const file = r.materials.find(m => m.name === '授权书')!
    expect(file).toMatchObject({ required: false, selected: false, relatedTaskTempIds: [r.tasks[0].tempId] })
    expect(r.evidence.some(e => file.evidenceIds.includes(e.id) && e.quote.includes(clause))).toBe(true)
  })
  it('学院提出要求时保留学生义务和相邻引文中的空格', () => {
    const content = '请提交报名表。  学院要求全体同学随表附授权书'
    const r = parse(content + '。')
    expect(r.materials.find(m => m.name === '授权书')).toMatchObject({ selected: true, required: true })
    expect(r.tasks[0].description).toBe(content)
  })
  it.each(['随报名表附成绩单', '随报名表一并附成绩单', '请随表附成绩单', '随表附上成绩单',
    '使用校外数据的同学还要随报名表附授权书'])('已归属附件不能遮住最后的整组撤回 %s', clause => {
    const r = parse('请于4月1日前填写报名表，4月2日前打印，4月3日前交到学院办公室，' + clause + '。以上均取消。')
    expect(r.tasks.some(t => t.selected)).toBe(false)
    expect(r.timePoints.some(p => p.selected)).toBe(false)
    expect(r.materials.some(m => m.selected)).toBe(false)
    expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })
  it('另有明确日期和动作时仍然单独上传', () => {
    const r = parse(form + report + condition + '另于4月10日9点前上传授权书。')
    const file = r.materials.find(m => m.name === '授权书')!
    expect(r.tasks.find(t => t.title === '上传授权书')).toMatchObject({ selected: false, materialTempIds: [file.tempId] })
    expect(r.timePoints.filter(t => t.relatedMaterialTempIds.includes(file.tempId)).map(t => t.normalizedValue))
      .toEqual(['2026-04-10T09:00:00+08:00'])
  })
})
