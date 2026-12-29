import { expect, it } from 'vitest'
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

it.each([
  ['请提交报名表', '纸质版交到教务处', '电子版上传到教学平台', '', ''],
  ['请提交报名表', '电子版上传至教学平台', '纸质版交至教务处', '', ''],
  ['请于4月7日前提交报名表', '纸质版交到教务处', '电子版上传到教学平台', '04-07', '04-07'],
  ['请递交报名表', '纸质版于4月7日17点前交到教务处', '电子版4月9日18点前上传到教学平台', '04-07T17', '04-09T18'],
  ['请上交报名表', '4月9日前电子版上传到教学平台', '4月7日前纸质版交到教务处', '04-07', '04-09'],
  ['请提交报名表', '纸质版交到教务处', '电子版4月9日前上传到教学平台', '', '04-09'],
])('两次投递各自携带材料、目标和原文 %s，%s，%s', (request, first, second, paper, digital) => {
  const result = recognize(request + '，' + first + '，' + second + '。')
  const tasks = tasksOf(result)
  expect(tasks).toHaveLength(2)
  expect(result.materials).toHaveLength(2)
  expect(result.timePoints).toHaveLength([paper, digital].filter(Boolean).length)
  for (const [mode, verb, channel, date] of [['纸质版', '提交', '教务处', paper], ['电子版', '上传', '教学平台', digital]]) {
    const task = tasks.find(t => t.title === verb + '报名表（' + mode + '）')!
    expect(task).toMatchObject({ selected: true, inferenceLevel: 'explicit' })
    const material = result.materials.find(m => task.materialTempIds.includes(m.tempId))!
    expect(material).toMatchObject({ name: '报名表', formatRequirements: [mode], submissionChannel: channel,
      quantity: null, required: true, selected: true, relatedTaskTempIds: [task.tempId] })
    for (const entity of [task, material]) {
      const quotes = result.evidence.filter(e => entity.evidenceIds.includes(e.id)).map(e => e.quote)
      expect(quotes).toEqual(expect.arrayContaining([request, first.includes(mode) ? first : second]))
      expect(quotes).not.toContain(first.includes(mode) ? second : first)
    }
    const times = result.timePoints.filter(t => t.relatedTaskTempIds.includes(task.tempId))
    expect(times).toHaveLength(date ? 1 : 0)
    if (date) {
      expect(times[0].normalizedValue).toContain('2026-' + date)
      expect(times[0]).toMatchObject({ selected: true, relatedMaterialTempIds: [material.tempId] })
    }
  }
})

it.each([
  '请提交报名表，纸质版交到教务处。', '纸质版交到教务处，电子版上传到教学平台。',
  '请提交报名表和成绩单，纸质版交到教务处，电子版上传到教学平台。',
  '请提交报名表，纸质版交到教务处，或电子版上传到教学平台。',
  '请提交报名表，纸质版交到教务处或电子版上传到教学平台。',
  '请提交报名表，纸质版交到教务处，电子版上传到教学平台，二选一。',
  '请提交报名表，纸质版交到教务处，电子版无需上传到教学平台。',
  '请提交报名表，纸质版交到教务处，电子版上传到教学平台？',
  '请提交报名表，纸质版交到教务处，纸质版交到学院办公室。',
  '请于4月7日前提交报名表，纸质版交到教务处，电子版4月9日前上传到教学平台。',
  '如需参评请提交报名表，纸质版交到教务处，电子版上传到教学平台。',
  '请提交报名表，纸质版交教务处，电子版上传教学平台。',
  '请提交报名表，纸质版交给老师，电子版发至学院邮箱。',
  '请提交报名表，纸质版交到教务处，电子版可上传到教学平台。',
  '请提交报名表，纸质版交到教务处，电子版（PDF）上传到教学平台。',
  '请提交报名表，纸质版交到教务处，电子版上传到教学平台。两种方式任一即可。',
  '请提交报名表，纸质版交到教务处，电子版上传到教学平台。无需再提交。',
])('不创建脱离材料的投递任务，提示核对 %s', content => {
  const result = recognize(content)
  expect(tasksOf(result).every(t => t.title.includes('报名表'))).toBe(true)
  expect(result.ambiguities.some(a => a.field === '提交要求' && a.message.includes('纸质版'))).toBe(true)
})

it('两个明确材料名已有去向时不替换', () => {
  const result = recognize('请提交纸质版报名表至教务处。请上传电子版成绩单至教学平台。')
  expect(result.materials.map(m => m.submissionChannel)).toEqual(['教务处', '教学平台'])
})

it.each([
  '请于4月7日前提交报名表，纸质版交到教务处，电子版上传到教学平台。无需再提交。',
  '请于4月7日前提交报名表，纸质版交到教务处，电子版上传到教学平台。以上均由班长负责。',
  '请于4月7日前提交报名表，纸质版交到教务处，电子版上传到教学平台。以上无需学生操作。',
  '请于4月7日前提交报名表，纸质版交到教务处，电子版上传到教学平台，报名表无需提交。',
])('补充限制不丢失，保留核对依据 %s', content => {
  const r = recognize(content)
  expect(tasksOf(r).some(t => t.selected)).toBe(false)
  expect(r.materials.some(m => m.selected)).toBe(false)
  expect(r.timePoints.some(p => p.selected)).toBe(false)
  expect(r.ambiguities.some(a => a.evidenceIds.some(id => r.evidence.some(e =>
    e.id === id && /无需|班长负责/u.test(e.quote))))).toBe(true)
})
it('两份文件各有两个办理地点和日期，投递次序可颠倒', () => {
  const r = recognize('请提交报名表，纸质版4月7日前交到教务处，电子版4月9日前上传到教学平台。'
    + '请提交成绩单，电子版4月10日前上传到学校系统，纸质版4月8日前交到学院办公室。')
  expect(tasksOf(r)).toHaveLength(4)
  expect(r.materials).toHaveLength(4)
  expect(r.timePoints).toHaveLength(4)
  for (const [file, mode, destination, date] of [
    ['报名表', '纸质版', '教务处', '07'], ['报名表', '电子版', '教学平台', '09'],
    ['成绩单', '纸质版', '学院办公室', '08'], ['成绩单', '电子版', '学校系统', '10'],
  ]) {
    const m = r.materials.find(m => m.name === file && m.formatRequirements[0] === mode)!
    expect(m).toMatchObject({ selected: true, submissionChannel: destination })
    const task = tasksOf(r).find(t => t.materialTempIds.includes(m.tempId))!
    const point = r.timePoints.find(p => p.relatedTaskTempIds.includes(task.tempId))
    expect(point).toMatchObject({ selected: true, normalizedValue: '2026-04-' + date, relatedMaterialTempIds: [m.tempId] })
    expect(r.evidence.filter(e => m.evidenceIds.includes(e.id)).map(e => e.quote)).toContain('请提交' + file)
  }
})
it('单独的活动不改变两条投递', () => {
  const r = recognize('请于4月7日前提交报名表，纸质版交到教务处，电子版上传到教学平台。4月9日参加答辩。')
  expect(tasksOf(r).map(t => t.title)).toEqual(['提交报名表（纸质版）', '上传报名表（电子版）'])
  expect(r.events).toMatchObject([{ title: '参加答辩', selected: true }])
  expect(r.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-07', '2026-04-07', '2026-04-09'])
})
it('独立要求与服从上下文的渠道片段分开处理', () => {
  const r = recognize('只交电子版，纸质版不再提交。另请于4月5日前提交申请表。')
  expect(tasksOf(r)).toMatchObject([{ title: '交电子版', selected: true }, { title: '提交申请表', selected: true }])
})
