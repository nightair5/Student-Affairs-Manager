import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewFacts'
import { isRecognitionResult } from './schema'

function read(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名材料要求', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(e => content.includes(e.quote))).toBe(true)
  return { ...result, tasks: tasksOf(result) }
}

const start = '请于4月7日前填写报名表，'
const date = '4月10日10点前'
const actions = [
  ['交到学院办公室', '交', '学院办公室'],
  ['上传至教学平台', '上传', '教学平台'],
  ['提交报名表至院办', '提交', '院办'],
  ['递交', '递交', undefined],
] as const

describe('交件前的打印或本人签字没有独立截止时间', () => {
  for (const [word, verb] of [['打印', '打印并'], ['本人签字', '签字并'], ['打印并签字', '打印并签字后'], ['打印签字', '打印签字后']]) {
    it.each(actions)(word + '后，后一个日期只属于交件 %s', (body, action, route) => {
      const phrase = start + word + '后于' + date + body + '。'
      const r = read(phrase)
      expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', verb + action + '报名表'])
      const t = r.tasks[1]
      expect(t).toMatchObject({ actionVerb: verb + action, actionObject: '报名表', selected: true, dependencyTempIds: [r.tasks[0].tempId] })
      expect(r.timePoints.map(p => p.rawText)).toEqual(['4月7日前', date])
      expect(r.timePoints[1]).toMatchObject({ type: 'submission_deadline', relatedTaskTempIds: [t.tempId] })
      expect(r.materials).toHaveLength(2)
      expect(r.materials[1]).toMatchObject({ name: '报名表', relatedTaskTempIds: [t.tempId] })
      expect(r.materials[1].submissionChannel ?? undefined).toBe(route)
    })
  }
})

describe('签字与盖章是交件材料的要求，不能把他人动作派给学生', () => {
  for (const word of ['导师签字', '指导教师签字', '老师签字', '经导师签字', '学院盖章', '盖章', '签字']) {
    it.each(actions)(word + '后 %s', (body, verb, route) => {
      const r = read(start + word + '后于' + date + body + '。')
      const uncertain = /^(导师|指导教师|老师|学院)/u.test(word)
      expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', verb + '报名表'])
      expect(r.tasks[1]).toMatchObject({ actionVerb: verb, actionObject: '报名表', selected: !uncertain,
        inferenceLevel: uncertain ? 'strong_inference' : 'explicit', dependencyTempIds: [r.tasks[0].tempId] })
      expect(r.materials.map(m => m.formatRequirements)).toEqual([[], [word]])
      expect(r.materials[1].submissionChannel ?? undefined).toBe(route)
      expect(r.materials[1].selected).toBe(!uncertain)
      expect(r.timePoints[1]).toMatchObject({ rawText: date, selected: !uncertain, type: 'submission_deadline' })
      expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(uncertain)
    })
  }
  it.each(['请', '由学生', '请同学们', '本人'])('签字后写清了交件人 %s', person => {
    const r = read(start + '导师签字之后' + person + '于' + date + '上传至教学平台。')
    expect(r.tasks[1]).toMatchObject({ title: '上传报名表', selected: true })
    expect(r.materials[1].formatRequirements).toEqual(['导师签字'])
  })
  it.each(['打印', '经导师签字', '签字', '导师签字'])('交件改期或撤回仍认同一关系 %s', step => {
    const original = start + step + '后于' + date + '上传至教学平台'
    const revised = read(original + '，现改为4月11日。')
    expect(revised.tasks).toHaveLength(2)
    expect(revised.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-07', '2026-04-11'])
    expect(revised.materials[1].submissionChannel).toBe('教学平台')
    expect(revised.tasks[1].dependencyTempIds).toEqual([revised.tasks[0].tempId])
    expect(read(original + '。以上均取消。').tasks.some(t => t.selected)).toBe(false)
  })
  it.each(['打印后由班长于4月10日前交到院办', '导师签字后由导师统一上传', '导师签字后老师于4月10日前上传',
    '打印后无需提交', '打印后于4月10日前不用提交', '打印后请勿于4月10日前上传至教学平台',
    '导师签字后于4月10日前上传吗？', '经导师签字后于4月10日前上传至教学平台？',
    '打印后于4月10日前交到院办吗？'])('不把代办、疑问、否定当成我的交件 %s', part => {
    const r = read(start + part + '。')
    expect(r.tasks.filter(t => t.selected).map(t => t.title)).toEqual(['填写报名表'])
  })
  it('换成不同材料不借用表名和填写关系', () => {
    const r = read(start + '打印后于4月10日前提交成绩单至院办。')
    expect(r.tasks[1]).toMatchObject({ title: '打印并提交成绩单', actionObject: '成绩单', selected: true, dependencyTempIds: [] })
    expect(r.materials[1]).toMatchObject({ name: '成绩单', submissionChannel: '院办' })
  })
  it('打印机、签字页等名词保持原样', () => {
    expect(read('请于4月7日前上传导师签字页。').tasks[0].actionObject).toBe('导师签字页')
    expect(read('请于4月7日前提交打印机使用登记表。').tasks[0].actionObject).toBe('打印机使用登记表')
  })
})

describe('准备和交件要求的边界', () => {
  it.each(['建议于', '可于', '自愿于', '可自行于'])('准备后选交仍须主动选择 %s', part => {
    const r = read(start + '打印后' + part + date + '交到院办。')
    expect(r.tasks[1]).toMatchObject({ title: '打印并交报名表', selected: false, inferenceLevel: 'optional_suggestion' })
    expect(r.materials[1]).toMatchObject({ name: '报名表', selected: false, submissionChannel: '院办' })
    expect(r.timePoints[1]).toMatchObject({ rawText: date, selected: false })
  })
  it('交件早于填写时保留两个原日期，交件待核对', () => {
    const r = read(start + '打印后于4月6日前交到院办。')
    expect(r.tasks[1]).toMatchObject({ title: '打印并交报名表', selected: false })
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07', '2026-04-06'])
    expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })
  it('两次明确写出同一天时不丢准备要求', () => {
    const r = read(start + '打印后于4月7日前交到院办。')
    expect(r.tasks[1]).toMatchObject({ title: '打印并交报名表', selected: true })
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07', '2026-04-07'])
  })
  it('打印后交件渠道二选一，保留动作并核对渠道', () => {
    const r = read(start + '打印后于' + date + '交到院办或上传至教学平台。')
    expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', '打印并提交报名表'])
    expect(r.materials[1].submissionChannel).toBeNull()
    expect(r.ambiguities.some(a => a.field === '提交渠道')).toBe(true)
  })
  it.each([
    ['打印', '打印', '交报名表'], ['签字', '签字', '交报名表'],
    ['打印并签字', '签字', '打印并交报名表'], ['打印签字', '打印', '签字并交报名表'],
    ['本人签字', '签字', '交报名表'], ['经导师签字', '导师签字', '交报名表'], ['经学院盖章', '盖章', '交报名表'],
  ])('仅取消准备中的一项，保留交件 %s 无需%s', (preparation, waiver, title) => {
    const r = read(start + preparation + '后于' + date + '交到院办，无需' + waiver + '。')
    expect(r.tasks[1]).toMatchObject({ title, selected: true, dependencyTempIds: [r.tasks[0].tempId] })
    expect(r.materials[1]).toMatchObject({ formatRequirements: [], submissionChannel: '院办' })
    expect(r.timePoints[1].rawText).toBe(date)
    expect(r.evidence.some(e => r.tasks[1].evidenceIds.includes(e.id) && e.quote.includes('无需' + waiver))).toBe(true)
  })
  it.each(['无需签字吗？', '无需签字页。', '无需学生签字。', '成绩单无需签字。'])('不错误取消导师签字 %s', tail => {
    const r = read(start + '经导师签字后于' + date + '交到院办，' + tail)
    expect(r.materials[1].formatRequirements).toEqual(['经导师签字'])
  })
})
