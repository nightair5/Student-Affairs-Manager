import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'

function parse(content: string) {
  return buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知', timezone: 'Asia/Shanghai',
    referenceTime: new Date('2026-03-08T00:00:00Z'), projects: [], tasks: [],
  })
}

describe('材料名与紧邻日期的归属', () => {
  it.each(['初稿截止4月20日', '初稿4月20日前', '初稿期限为4月20日'])('同一份材料只补时间 %s', field => {
    const source = '请提交初稿，' + field
    const result = parse(source)
    expect(tasksOf(result).map(t => t.title)).toEqual(['提交初稿'])
    expect(result.materials.map(m => m.name)).toEqual(['初稿'])
    expect(result.timePoints).toMatchObject([{ selected: true, normalizedValue: '2026-04-20',
      relatedTaskTempIds: [tasksOf(result)[0].tempId], relatedMaterialTempIds: [result.materials[0].tempId] }])
    expect(result.evidence.some(e => e.quote === source)).toBe(true)
  })

  it.each([
    ['请上传报名表，成绩单截止4月20日', '上传报名表', '上传成绩单', '成绩单'],
    ['请于4月7日交初稿，4月20日终稿', '交初稿', '交终稿', '终稿'],
    ['请于4月7日前提交讲义，作业4月20日截止', '提交讲义', '提交作业', '作业'],
  ])('不同材料只给出未勾选的推断 %s', (source, first, second, name) => {
    const result = parse(source)
    const tasks = tasksOf(result)
    expect(tasks).toMatchObject([{ title: first, selected: true }, { title: second, selected: false, inferenceLevel: 'strong_inference' }])
    const material = result.materials.find(m => m.name === name)
    expect(material).toMatchObject({ selected: false, relatedTaskTempIds: [tasks[1].tempId] })
    const dates = result.timePoints
    expect(dates.map(t => t.normalizedValue)).toEqual(source.includes('4月7日') ? ['2026-04-07', '2026-04-20'] : ['2026-04-20'])
    expect(dates.at(-1)).toMatchObject({ selected: false, relatedTaskTempIds: [tasks[1].tempId], relatedMaterialTempIds: [material?.tempId] })
    expect(result.evidence.some(e => e.quote === source)).toBe(true)
    expect(result.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })

  it.each([
    '请提交报名表和成绩单，成绩单截止4月20日。',
    '请提交报名表，成绩单和登记表截止4月20日。',
    '请提交报名表，成绩单截止4月20日吗？',
    '请提交报名表，成绩单4月20日截止？',
    '请提交报名表，若入选成绩单截止4月20日。',
    '如入选请提交报名表，成绩单截止4月20日。',
    '请提交报名表，可选成绩单截止4月20日。',
    '请提交报名表，成绩单查询截止4月20日。',
    '请提交报名表，成绩单是否截止4月20日？',
    '请提交报名表，成绩单4月20日截止吗？',
    '请提交报名表，成绩单截止4月20日或4月23日。',
    '请提交报名表，成绩单截止4月31日。',
    '请提交报名表；成绩单截止4月20日。',
  ])('不把局部或不确定日期套给整个任务 %s', source => {
    const result = parse(source)
    expect(tasksOf(result)).toHaveLength(1)
    expect(result.timePoints).toHaveLength(0)
    expect(result.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })

  it('已写明的日期不被另一日期覆盖', () => {
    const result = parse('请于4月7日交初稿，初稿截止4月20日。')
    expect(tasksOf(result)).toHaveLength(1)
    expect(result.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-07'])
    expect(result.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })

  it.each(['成绩单无需提交', '4月20日的成绩单', '4月20日成绩单发布', '4月20日参加答辩'])('保留独立语义 %s', clause => {
    const result = parse('请提交报名表，' + clause + '。')
    expect(tasksOf(result).map(t => t.title)).toEqual(['提交报名表'])
    expect(tasksOf(result)[0].timePointTempIds).toEqual([])
    expect(result.events).toHaveLength(clause.includes('答辩') ? 1 : 0)
  })

  it.each(['发布成绩单', '查看成绩单', '公布名单', '收到终稿'])('日期后另有谓语时不借用提交动作 %s', verb => {
    const result = parse('请于4月7日交初稿，4月20日' + verb + '。')
    expect(tasksOf(result).map(t => t.title)).toEqual(['交初稿'])
    expect(result.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-07'])
  })

  it.each([
    '请填写报名表，成绩单截止4月20日。',
    '请准备报名表，成绩单截止4月20日。',
    '请上传申请书，初审截止4月20日。',
    '请提交论文，评审截止时间为4月20日。',
    '请提交报告，证件照最晚4月20日。',
    '请提交申请书，成绩单期限为4月20日吗？',
    '请提交报告，审核期限为4月20日。',
    '请上传报告，报名表于4月7日之前截止？',
  ])('不把其他对象或其他阶段日期回填给上一项 %s', source => {
    const g = parse(source)
    expect(tasksOf(g)[0].timePointTempIds).toEqual([])
    expect(g.ambiguities.some(a => a.field === '提交要求' && a.evidenceIds.some(id =>
      g.evidence.find(e => e.id === id)?.quote.includes('4月')))).toBe(true)
  })

  it.each(['请提交报名表，报名表提交截止于4月20日。', '请提交初稿，初稿4月20日。'])('同名的补充日期保留单一关联 %s', source => {
    const g = parse(source)
    expect(tasksOf(g)).toHaveLength(1)
    expect(g.timePoints).toMatchObject([{ normalizedValue: '2026-04-20', selected: true }])
  })

  it('孤立的截止日期问句不会变成已定日期', () => {
    const g = parse('请提交报名表，截止时间为4月20日？')
    expect(tasksOf(g)).toMatchObject([{ title: '提交报名表', timePointTempIds: [] }])
    expect(g.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })

  it('不能把第三份材料日期直接套到一次推断上，保留其未分配的日期说明', () => {
    const g = parse('请提交报名表，成绩单截止4月20日，资格证截止4月21日。')
    expect(tasksOf(g)).toMatchObject([{ title: '提交报名表' }, { title: '提交成绩单', selected: false }])
    expect(g.timePoints).toMatchObject([{ selected: false, normalizedValue: '2026-04-20' }])
    expect(g.ambiguities.some(a => a.field === '提交要求' && a.evidenceIds.some(id =>
      g.evidence.find(e => e.id === id)?.quote === '资格证截止4月21日'))).toBe(true)
  })

  it('已明确属于学院的审核不会变成学生的时间或核对负担', () => {
    const g = parse('请提交报告，学院审核期限为4月20日。')
    expect(tasksOf(g)).toMatchObject([{ title: '提交报告', timePointTempIds: [] }])
    expect(g.timePoints).toEqual([])
    expect(g.ambiguities).toEqual([])
  })

  it.each(['截止日期为4月8日', '4月8日前截止', '提交截止时间为4月8日', '最晚4月8日前', '截止到4月8日'])('仍接回明确的通用字段 %s', tail => {
    const g = parse('请提交报告，' + tail + '。')
    expect(tasksOf(g).map(t => t.title)).toEqual(['提交报告'])
    expect(g.timePoints).toMatchObject([{ selected: true, normalizedValue: '2026-04-08' }])
  })

  it('保留同一材料原有渠道和日期两处证据', () => {
    const g = parse('请在学院网站上传成绩单，成绩单截止4月8日。')
    expect(tasksOf(g).map(t => t.title)).toEqual(['上传成绩单'])
    expect(g.materials).toMatchObject([{ name: '成绩单', submissionChannel: '学院网站' }])
    expect(g.timePoints).toMatchObject([{ normalizedValue: '2026-04-08' }])
  })

  it('保留无材料名的期限和重复写明的动作', () => {
    expect(parse('请提交报名表，截止4月20日。').timePoints).toMatchObject([{ selected: true, normalizedValue: '2026-04-20' }])
    expect(tasksOf(parse('请上传报名表，4月20日前提交成绩单。')).map(t => t.title)).toEqual(['上传报名表', '提交成绩单'])
  })
})
