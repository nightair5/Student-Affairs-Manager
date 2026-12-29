import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function parse(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知', timezone: 'Asia/Shanghai',
    referenceTime: new Date('2026-03-08T00:00:00Z'), projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  for (const ref of result.evidence) expect(content).toContain(ref.quote)
  return result
}

const request = '请于4月7日前提交报名表和成绩单'
const routes = '报名表交至教务处，成绩单交至学院办公室'

describe('同一批交件的逐件去向', () => {
  it.each([routes, '成绩单交到学院办公室，报名表提交至教务处', '报名表交至 教务处, 成绩单交到 学院办公室'])('按原材料名称绑定，不增建无截止的重复任务 %s', lines => {
    const result = parse(request + '，' + lines + '。')
    const tasks = tasksOf(result)
    expect(tasks).toHaveLength(1)
    expect(result.materials).toHaveLength(2)
    expect(tasks[0]).toMatchObject({ title: '提交报名表和成绩单', selected: true,
      materialTempIds: result.materials.map(m => m.tempId), timePointTempIds: [result.timePoints[0].tempId] })
    expect(result.timePoints).toMatchObject([{ normalizedValue: '2026-04-07',
      relatedTaskTempIds: [tasks[0].tempId], relatedMaterialTempIds: tasks[0].materialTempIds }])
    expect(result.materials.map(m => [m.name, m.submissionChannel])).toEqual([['报名表', '教务处'], ['成绩单', '学院办公室']])
    for (const m of result.materials) {
      expect(m.relatedTaskTempIds).toEqual([tasks[0].tempId])
      const quotes = result.evidence.filter(e => m.evidenceIds.includes(e.id)).map(e => e.quote)
      expect(quotes).toEqual([request, lines.split(/[，,]/u).map(s => s.trim()).find(s => s.startsWith(m.name))])
    }
  })

  it('交件去向与各自的独立截止、格式和文件名保持一致', () => {
    const result = parse('请提交报名表和成绩单，成绩单4月8日截止，报名表4月7日截止，' + routes + '。报名表文件名为学号。成绩单格式为PDF。')
    expect(tasksOf(result).map(t => t.title)).toEqual(['提交报名表', '提交成绩单'])
    expect(result.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07', '2026-04-08'])
    expect(result.materials).toMatchObject([
      { name: '报名表', submissionChannel: '教务处', namingRequirements: ['学号'], formatRequirements: [] },
      { name: '成绩单', submissionChannel: '学院办公室', namingRequirements: [], formatRequirements: ['PDF'] },
    ])
    expect(result.ambiguities).toEqual([])
  })

  it('保留明确的格式，不借用下一场活动的时间', () => {
    const result = parse('请提交PDF报名表和DOCX成绩单，' + routes + '。4月9日参加班会。')
    expect(tasksOf(result)).toMatchObject([{ timePointTempIds: [] }])
    expect(result.events).toHaveLength(1)
    expect(result.materials.map(m => m.formatRequirements)).toEqual([['PDF'], ['DOCX']])
  })

  it.each([['报名表', '作品集'], ['论文集', '照片集'], ['作品集', '视频集']])('沿用完整名称给集合类材料匹配单独的截止和渠道 %s %s', (a, b) => {
    const result = parse('请提交' + a + '和' + b + '，' + b + '4月7日截止，' + a + '4月20日截止，'
      + b + '交至学院办公室，' + a + '交至教务处。')
    // Review groups may sort by deadline. Assert the exact task for each
    // document in source order, including both directions of the time link.
    const tasks = tasksOf(result)
    expect(tasks).toHaveLength(2)
    expect(result.materials.map(m => tasks.find(t => t.materialTempIds.includes(m.tempId))?.title))
      .toEqual(['提交' + a, '提交' + b])
    result.materials.forEach((m, i) => {
      const t = tasks.find(t => t.title === '提交' + m.name)!
      expect(t.materialTempIds).toEqual([m.tempId])
      expect(t.timePointTempIds).toEqual([result.timePoints[i].tempId])
      expect(result.timePoints[i].relatedTaskTempIds).toEqual([t.tempId])
      expect(result.timePoints[i].relatedMaterialTempIds).toEqual([m.tempId])
    })
    expect(result.materials.map(m => [m.name, m.submissionChannel])).toEqual([[a, '教务处'], [b, '学院办公室']])
    expect(result.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-20', '2026-04-07'])
    expect(result.ambiguities).toEqual([])
  })

  it.each([true, false])('不受前后独立且有明确截止的另一项交件影响 %s', first => {
    const other = '请于4月10日17点前上传论文。'
    const batch = request + '，' + routes + '。'
    const result = parse(first ? other + batch : batch + other)
    const tasks = tasksOf(result)
    expect(tasks).toHaveLength(2)
    const paper = tasks.find(t => t.title === '上传论文')!
    expect(result.materials.filter(m => !paper.materialTempIds.includes(m.tempId)).map(m => m.submissionChannel))
      .toEqual(['教务处', '学院办公室'])
    expect(result.timePoints.find(t => t.normalizedValue === '2026-04-10T17:00:00+08:00')?.relatedTaskTempIds).toEqual([paper.tempId])
  })

  it.each([
    request + '，' + routes + '。请于4月10日17点前上传成绩单。',
    request + '，' + routes + '。请于4月10日17点前补交。',
    request + '，报名表另交至教务处，成绩单交至学院办公室。',
    request + '，报名表交至教务处。',
    request + '，' + routes + '？',
    request + '，' + routes + '，二选一。',
    request + '，' + routes + '。成绩单无需提交。',
    request + '，报名表交至教务处，成绩单4月8日前交至学院办公室。',
    request + '，报名表交至教务处，报名表交至学院办公室。',
    request + '，报名表交至教务处，申请书交至学院办公室。',
    request + '。\n\n' + routes + '。',
    request + '，' + routes + '，成绩单交至课程平台。',
    request + '，' + routes + '，改交至学生处。',
    request + '，' + routes + '。报名表提交渠道改为学院邮箱。',
    '请于4月7日前在学院网站提交报名表和成绩单，' + routes + '。',
    '若入围，' + request + '，' + routes + '。',
    '请提交报名表或成绩单，' + routes + '。',
    '请提交报名表，另附成绩单，' + routes + '。',
  ])('不合并独立动作、不完整归属或条件说明 %s', source => {
    const result = parse(source)
    expect(tasksOf(result).length).toBeGreaterThan(1)
    expect(result.materials.slice(0, 2).some(m => ['教务处', '学院办公室'].includes(m.submissionChannel ?? ''))).toBe(false)
  })

  it('两份需另送的材料不覆盖已有线上渠道', () => {
    const result = parse('请于4月7日前在学院网站提交报名表和成绩单，' + routes + '。')
    expect(result.materials.map(m => m.submissionChannel)).toEqual(['学院网站', '学院网站', '教务处', '学院办公室'])
  })
})
