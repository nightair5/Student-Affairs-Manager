import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'

function parse(content: string) {
  return buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知', timezone: 'Asia/Shanghai',
    referenceTime: new Date('2026-03-08T00:00:00Z'), projects: [], tasks: [],
  })
}

describe('两份明示交件材料，各有清晰日期', () => {
  it.each([
    ['请提交初稿和终稿', '初稿4月7日前', '终稿4月20日前', '初稿', '终稿'],
    ['请提交报名表和成绩单', '成绩单截止4月20日', '报名表截止4月7日', '报名表', '成绩单'],
    ['请提交讲义、课件', '课件期限为4月20日', '讲义4月7日截止', '讲义', '课件'],
  ])('按材料原顺序建项并按名称归属日期 %s', (head, a, b, first, second) => {
    const source = [head, a, b].join('，') + '。'
    const result = parse(source)
    const tasks = tasksOf(result)
    expect(tasks.map(t => t.title)).toEqual(['提交' + first, '提交' + second])
    expect(result.ambiguities).toEqual([])
    expect(result.evidence.every(e => source.includes(e.quote))).toBe(true)
    expect(result.materials).toHaveLength(2)
    expect(result.timePoints).toHaveLength(2)
    tasks.forEach((task, i) => {
      const material = result.materials[i]
      const time = result.timePoints[i]
      expect(task).toMatchObject({ selected: true, inferenceLevel: 'explicit',
        materialTempIds: [material.tempId], timePointTempIds: [time.tempId] })
      expect(material).toMatchObject({ name: task.actionObject, selected: true, relatedTaskTempIds: [task.tempId] })
      expect(time).toMatchObject({ selected: true, normalizedValue: i ? '2026-04-20' : '2026-04-07',
        relatedTaskTempIds: [task.tempId], relatedMaterialTempIds: [material.tempId] })
      const quotes = result.evidence.filter(e => time.evidenceIds.includes(e.id)).map(e => e.quote)
      expect(quotes).toContain(head)
      expect(quotes).toContain(a.startsWith(material.name) ? a : b)
      expect(quotes).not.toContain(a.startsWith(material.name) ? b : a)
    })
  })

  it('保留明确的共用渠道、各自的格式和时刻', () => {
    const result = parse('请上传PDF初稿和DOCX终稿至教学平台，初稿4月7日16点前，终稿4月20日18点前。')
    expect(tasksOf(result).map(t => t.title)).toEqual(['上传初稿', '上传终稿'])
    expect(result.materials).toMatchObject([
      { name: '初稿', formatRequirements: ['PDF'], submissionChannel: '教学平台' },
      { name: '终稿', formatRequirements: ['DOCX'], submissionChannel: '教学平台' },
    ])
    expect(result.timePoints.map(t => t.rawText)).toEqual(['4月7日16点前', '4月20日18点前'])
  })

  it('后文单独标明的格式、文件名和渠道仍归原材料', () => {
    const result = parse('请提交报名表和成绩单，成绩单截止4月20日，报名表截止4月7日。'
      + '报名表提交渠道：教学平台。成绩单提交渠道：学院邮箱。报名表文件格式为PDF。成绩单命名格式为学号加姓名。')
    expect(tasksOf(result)).toHaveLength(2)
    expect(result.materials).toMatchObject([
      { name: '报名表', submissionChannel: '教学平台', formatRequirements: ['PDF'], namingRequirements: [] },
      { name: '成绩单', submissionChannel: '学院邮箱', formatRequirements: [], namingRequirements: ['学号加姓名'] },
    ])
  })

  it.each([
    '请提交初稿和终稿，初稿4月7日前。',
    '请提交初稿和终稿，初稿4月7日前，初稿4月20日前。',
    '请提交初稿和终稿，初稿4月7日前，终稿4月20日前，终稿4月25日前。',
    '请提交初稿和终稿，初稿4月7日前，终稿4月31日前。',
    '请提交初稿和终稿，初稿4月7日前，终稿截止暂定4月20日。',
    '请提交初稿和终稿，初稿4月7日前，终稿4月20日前？',
    '请提交初稿和终稿，初稿4月7日前，终稿4月20日前。终稿不用交。',
    '请提交初稿和终稿，初稿4月7日前，终稿4月20日前，二选一。',
    '请提交初稿和终稿，初稿4月7日前，终稿4月20日前。二选一。',
    '请提交初稿和终稿，初稿4月7日前，终稿4月20日前。以上时间暂定。',
    '请提交初稿和终稿，初稿4月7日前，终稿4月20日前。仅限入选者。',
    '以下是示例。请提交初稿和终稿，初稿4月7日前，终稿4月20日前。',
    '请问，请提交初稿和终稿，初稿4月7日前，终稿4月20日前。',
    '请提交初稿或终稿，初稿4月7日前，终稿4月20日前。',
    '若入选请提交初稿和终稿，初稿4月7日前，终稿4月20日前。',
    '请提交初稿和终稿，初稿4月7日前，若入选终稿4月20日前。',
    '请提交初稿和终稿，初稿4月7日前，终稿时间待定。',
    '请提交初稿和终稿，初稿4月7日前，海报4月20日前。',
    '请提交初稿和初稿，初稿4月7日前，初稿4月20日前。',
    '请提交初稿、终稿和海报，初稿4月7日前，终稿4月20日前。',
  ])('不把歧义组拆成两项 %s', source => {
    const result = parse(source)
    expect(tasksOf(result)).toHaveLength(1)
    expect(result.timePoints).toEqual([])
    expect(result.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })

  it.each(['。', '，'])('保留相邻独立的活动，不借用活动日期 %s', separator => {
    const result = parse('请提交初稿和终稿，初稿4月7日前，终稿4月20日前' + separator + '4月21日参加班会。')
    expect(tasksOf(result).map(t => t.title)).toEqual(['提交初稿', '提交终稿'])
    expect(result.events).toHaveLength(1)
    expect(result.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07', '2026-04-20', '2026-04-21'])
  })

  it('保留逗号后明确属于其中一份材料的文件格式', () => {
    const result = parse('请提交初稿和终稿，初稿4月7日前，终稿4月20日前，初稿格式为PDF。')
    expect(tasksOf(result)).toHaveLength(2)
    expect(result.materials.map(m => m.formatRequirements)).toEqual([['PDF'], []])
  })

  it.each(['仅限入围者，请', '请入选学生', '可选'])('保留适用范围 %s', lead => {
    const result = parse(lead + '提交初稿和终稿，初稿4月7日前，终稿4月20日前。')
    expect(tasksOf(result)).toMatchObject([{ title: '提交初稿和终稿', selected: false }])
    expect(result.timePoints).toEqual([])
  })

  it('不覆盖已有的总时限', () => {
    const result = parse('请于4月10日前提交初稿和终稿，初稿4月7日前，终稿4月20日前。')
    expect(tasksOf(result).map(t => t.title)).toEqual(['提交初稿和终稿'])
    expect(result.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-10'])
  })
})
