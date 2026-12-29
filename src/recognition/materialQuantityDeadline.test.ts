import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewFacts'
import { isRecognitionResult } from './schema'

function recognize(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date('2026-03-08T00:00:00.000Z'), timezone: 'Asia/Shanghai', projects: [], tasks: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  return result
}

describe('带份数的交件与紧邻同名截止日期', () => {
  it.each([
    ['请提交报名表一式两份', '报名表4月7日前', '报名表', 2],
    ['请提交报名表一式2份', '报名表截止4月7日', '报名表', 2],
    ['请递交成绩单2份', '成绩单截止日期为4月7日', '成绩单', 2],
    ['请报送实习总结一式三份', '实习总结4月7日前', '实习总结', 3],
    ['请递交一式两份的协议书', '协议书4月7日前', '协议书', 2],
    ['请提交身份证复印件（一式两份）', '身份证复印件4月7日前', '身份证复印件', 2],
    ['请上传报名表（PDF）一式两份', '报名表4月7日前', '报名表', 2],
    ['请将登记表一式两份交到教务处', '登记表4月7日前', '登记表', 2],
  ] as const)('只保留一项明确交件 %s，%s', (request, label, name, quantity) => {
    const quote = request + '，' + label
    const result = recognize(quote + '。')
    const tasks = tasksOf(result)
    expect(tasks).toHaveLength(1)
    expect(result.materials).toHaveLength(1)
    expect(result.timePoints).toHaveLength(1)
    const [task] = tasks
    const [material] = result.materials
    const [time] = result.timePoints
    expect(task).toMatchObject({ selected: true, inferenceLevel: 'explicit', materialTempIds: [material.tempId], timePointTempIds: [time.tempId] })
    expect(material).toMatchObject({
      name, quantity, selected: true, relatedTaskTempIds: [task.tempId],
      formatRequirements: request.includes('PDF') ? ['PDF'] : [], submissionChannel: request.includes('教务处') ? '教务处' : null,
    })
    expect(time).toMatchObject({
      normalizedValue: '2026-04-07', selected: true, relatedMaterialTempIds: [material.tempId], relatedTaskTempIds: [task.tempId],
    })
    for (const entity of [task, material, time]) {
      expect(result.evidence.some(ref => entity.evidenceIds.includes(ref.id) && ref.quote === quote)).toBe(true)
    }
    expect(result.ambiguities.filter(a => a.field === '提交要求')).toHaveLength(0)
  })

  it.each([
    '请提交报名表一式两份，成绩单4月7日前。', '请提交报名表一式两份，报名表4月7日前？',
    '请提交报名表一式两份，报名表截止4月7日，报名表截止4月20日。',
    '请提交报名表一式两份。报名表4月7日前。', '请提交报名表一式两份；报名表4月7日前。',
    '请提交报名表一式两份，报名表（PDF或DOCX）4月7日前。', '请提交报名表一式两份，报名表暂定4月7日前。',
    '请提交报名表和成绩单一式两份，报名表4月7日前。', '请提交报名表一式两份，报名表4月7日前，实际要求改为三份。',
  ])('不把不确定日期强加给已有交件 %s', content => {
    const result = recognize(content)
    const first = tasksOf(result)[0]
    expect(first).toMatchObject({ selected: true, timePointTempIds: [] })
    expect(result.timePoints.some(point => point.selected && point.relatedTaskTempIds.includes(first.tempId))).toBe(false)
  })

  it('已写明的日期不被不同日期覆盖', () => {
    const result = recognize('请于4月7日前提交报名表一式两份，报名表4月20日前。')
    const first = tasksOf(result)[0]
    expect(result.timePoints.filter(point => point.relatedTaskTempIds.includes(first.tempId))
      .map(point => point.normalizedValue)).toEqual(['2026-04-07'])
  })
})

describe('份数不改变同名材料的格式、签字或命名归属', () => {
  it.each(['申请表', '报名表', '实习总结', '课程心得'])('同一份 %s 的补充要求可以回看原文', name => {
    const source = '请于4月7日前提交' + name + '一式两份，' + name + '需签字。' + name + '命名为姓名。'
    const result = recognize(source)
    expect(tasksOf(result)).toHaveLength(1)
    expect(result.materials).toMatchObject([{
      name, quantity: 2, formatRequirements: [name + '需签字'], namingRequirements: ['姓名'],
    }])
    const quotes = result.evidence.filter(e => result.materials[0].evidenceIds.includes(e.id)).map(e => e.quote)
    expect(quotes).toEqual(expect.arrayContaining(['请于4月7日前提交' + name + '一式两份', name + '需签字', name + '命名为姓名']))
  })
  it.each(['报名表', '实习总结'])('数量、紧邻后置日期与其后的命名属于同一份 %s', name => {
    const result = recognize('请提交' + name + '（PDF）一式两份，' + name + '截止4月10日17点。' + name + '命名为学号。')
    expect(tasksOf(result)).toHaveLength(1)
    expect(result.materials).toMatchObject([{ name, quantity: 2, formatRequirements: ['PDF'], namingRequirements: ['学号'] }])
    expect(result.timePoints).toMatchObject([{ normalizedValue: '2026-04-10T17:00:00+08:00', selected: true }])
  })
  it('不能忽略改期或重名风险，也不为选交项目增加份数', () => {
    const r = recognize('请提交申请书一式两份，申请书4月7日前。申请书截止4月15日。')
    expect(tasksOf(r)[0].timePointTempIds).toEqual([])
    expect(recognize('报名成功者可自愿提交申请书一式两份。').materials.every(m => !m.quantity)).toBe(true)
  })
})
