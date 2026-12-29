import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'

function parse(content: string) {
  return buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知', timezone: 'Asia/Shanghai',
    referenceTime: new Date('2026-03-08T00:00:00Z'), projects: [], tasks: [],
  })
}

describe('交件指令与独立的截止标签', () => {
  it.each(['截止4月20日', '4月20日截止', '期限为4月20日', '的截止时间为4月20日', '4月20日前截止'])('另交的对象不含时间标签 %s', label => {
    const second = '另交成绩单' + label
    const result = parse('请提交报名表，' + second + '。')
    const tasks = tasksOf(result)
    expect(tasks).toMatchObject([
      { title: '提交报名表', timePointTempIds: [], selected: true },
      { title: '交成绩单', inferenceLevel: 'explicit', selected: true, description: second },
    ])
    expect(result.materials.map(m => m.name)).toEqual(['报名表', '成绩单'])
    expect(result.timePoints).toMatchObject([{ selected: true, normalizedValue: '2026-04-20',
      relatedTaskTempIds: [tasks[1].tempId], relatedMaterialTempIds: [result.materials[1].tempId] }])
    expect(result.evidence.some(e => e.quote === second)).toBe(true)
  })

  it.each(['选交成绩单截止4月20日', '可以选交成绩单期限为4月20日', '选交成绩单，截止4月20日',
    '4月20日前选交成绩单', '可选交成绩单，截止4月20日', '自愿交成绩单截止4月20日'])('选交项、材料与时点均未勾选 %s', clause => {
    const result = parse('请提交报名表，' + clause + '。')
    const tasks = tasksOf(result)
    expect(tasks).toMatchObject([
      { title: '提交报名表', selected: true, timePointTempIds: [] },
      { title: '交成绩单', selected: false, inferenceLevel: 'optional_suggestion' },
    ])
    expect(result.materials).toMatchObject([{ name: '报名表', selected: true }, { name: '成绩单', selected: false }])
    expect(result.timePoints).toMatchObject([{ normalizedValue: '2026-04-20', selected: false,
      relatedTaskTempIds: [tasks[1].tempId], relatedMaterialTempIds: [result.materials[1].tempId] }])
  })

  it.each(['选交成绩单', '请选交成绩单', '成绩单选交', '成绩单为选交材料', '成绩单（选交）', '选交材料：成绩单', '选交材料为成绩单'])('未写时间的选交也不是必交 %s', source => {
    const result = parse(source)
    expect(tasksOf(result)).toMatchObject([{ title: '交成绩单', selected: false, inferenceLevel: 'optional_suggestion' }])
    expect(result.materials).toMatchObject([{ name: '成绩单', selected: false }])
  })

  it('保留格式、投递渠道和原文', () => {
    const source = '请上传PDF报告至教务平台截止4月20日18时'
    const result = parse(source)
    expect(tasksOf(result)).toMatchObject([{ title: '上传PDF报告', description: source }])
    expect(result.materials).toMatchObject([{ name: '报告', submissionChannel: '教务平台', formatRequirements: ['PDF'] }])
    expect(result.timePoints.map(t => t.rawText)).toEqual(['4月20日18时'])
  })

  it.each(['另交成绩单截止4月20日？', '是否选交成绩单截止4月20日？', '选交成绩单截止4月20日吗？', '另交成绩单是否截止4月20日？'])('不把交件问句变成确定任务 %s', clause => {
    const result = parse('请提交报名表，' + clause)
    expect(tasksOf(result).filter(t => t.selected).map(t => t.title)).toEqual(['提交报名表'])
    expect(result.timePoints.some(t => t.selected)).toBe(false)
    expect(result.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })

  it.each(['请填报名表', '请填登记表', '请填申请表', '请填好报名表', '请填调查问卷', '请填问卷'])('只把表单前的填理解为填写 %s', source => {
    const result = parse(source)
    const name = source.replace(/^请填好?/u, '')
    expect(tasksOf(result)).toMatchObject([{ actionVerb: '填写', actionObject: name, selected: true, description: source }])
    expect(result.materials.map(m => m.name)).toEqual([name])
  })

  it.each(['请于4月7日前填报名表', '请填报名表截止4月7日', '请填报名表，报名表截止4月7日'])('表单与日期一起保留 %s', source => {
    const result = parse(source)
    expect(tasksOf(result)).toMatchObject([{ title: '填写报名表', selected: true }])
    expect(result.materials.map(m => m.name)).toEqual(['报名表'])
    expect(result.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07'])
  })

  it.each(['请填报志愿', '请填报志愿表', '请填报报名表', '请提交报名截止说明', '请提交成绩单截止日期说明'])('保留原指令和正常名称 %s', source => {
    const result = parse(source)
    expect(tasksOf(result).map(t => t.title)).toEqual([source.slice(1)])
  })

  it.each(['选交成绩单截止时间暂定4月20日', '选交成绩单截止4月20日或4月23日', '选交成绩单截止日期待定', '选交成绩单（4月20日截止）', '另交成绩单（选交）'])('选交标记独立于时间是否确定 %s', source => {
    const result = parse(source)
    expect(tasksOf(result)).toMatchObject([{ title: '交成绩单', inferenceLevel: 'optional_suggestion', selected: false }])
    expect(result.materials).toMatchObject([{ name: '成绩单', selected: false }])
    expect(result.timePoints.every(t => !t.selected)).toBe(true)
  })

  it('没有具体对象的选交提醒不产生额外任务', () => {
    const result = parse('请提交报名表，选交材料截止4月20日。')
    expect(tasksOf(result).map(t => t.title)).toEqual(['提交报名表'])
    expect(result.timePoints).toEqual([])
    expect(result.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })

  it('未选交是对象限制，不是新的选交动作', () => {
    const result = parse('未选交成绩单的同学请补交。')
    expect(tasksOf(result)).toMatchObject([{ title: '补交成绩单', selected: false }])
  })

  it.each(['入选后交成绩单截止4月20日', '若入选请交成绩单截止4月20日'])('不把入选条件与选交混淆 %s', source => {
    const result = parse(source)
    expect(tasksOf(result)).toMatchObject([{ title: '交成绩单', selected: false, inferenceLevel: 'explicit' }])
  })

  it.each(['已选交成绩单', '已经选交成绩单', '未选交成绩单的同学不用补交', '无需填报名表', '请不要交成绩单', '已填报名表', '交流记录', '不用提交报名表截止4月7日'])('否定、完成或描述不能产生任务 %s', source => {
    expect(tasksOf(parse(source))).toEqual([])
  })
})

describe('选交资格与能否提取出材料独立', () => {
  it.each(['奖状', '护照', '获奖证书', '课程讲义'])('常规附件名保留且标为选交 %s', name => {
    const result = parse('选交材料：' + name + '截止4月20日。')
    expect(tasksOf(result)).toMatchObject([{ title: '交' + name, selected: false, inferenceLevel: 'optional_suggestion' }])
    expect(result.materials).toMatchObject([{ name, required: false, selected: false }])
    expect(result.timePoints).toMatchObject([{ normalizedValue: '2026-04-20', selected: false }])
  })

  it.each(['心得', '课外活动经历', '简历或奖状'])('直接明示选交时，不因材料类型陌生而变为默认任务 %s', name => {
    const result = parse('请选交' + name + '截止4月20日。')
    expect(tasksOf(result)).toMatchObject([{ title: '交' + name, selected: false, inferenceLevel: 'optional_suggestion' }])
    expect(result.materials.every(m => !m.required && !m.selected)).toBe(true)
    expect(result.timePoints).toMatchObject([{ normalizedValue: '2026-04-20', selected: false }])
  })
})
