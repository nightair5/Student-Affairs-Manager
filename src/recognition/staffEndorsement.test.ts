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
const sign = '4月9日前由导师签字'
const finish = '4月12日10点前交到院办'
const actions = [
  ['交到院办', '交', '院办'], ['上传至教学平台', '上传', '教学平台'],
  ['递交报名表至学院办公室', '递交', '学院办公室'], ['提交', '提交', null],
] as const

describe('签章办理日只属于材料要求，不能冒充学生的交件日', () => {
  for (const word of ['由导师签字', '经导师签字', '由指导教师签字', '经老师签名', '由学院盖章',
    '经学院盖章', '导师签字', '老师签名', '学院盖章', '导师统一签字', '经导师签字确认']) {
    it.each(actions)(word + '，随后 %s', (body, verb, channel) => {
      const phrase = '4月9日前' + word
      const uncertain = !/^(?:经|由)/u.test(word)
      const r = read(start + phrase + '，4月12日10点前' + body + '。')
      expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', verb + '报名表'])
      expect(r.tasks[1]).toMatchObject({ actionObject: '报名表', dependencyTempIds: [r.tasks[0].tempId],
        selected: !uncertain, inferenceLevel: uncertain ? 'strong_inference' : 'explicit' })
      expect(r.timePoints.map(p => p.rawText)).toEqual(['4月7日前', '4月12日10点前'])
      expect(r.timePoints[1]).toMatchObject({ type: 'submission_deadline', selected: !uncertain, relatedTaskTempIds: [r.tasks[1].tempId] })
      expect(r.materials.map(m => m.formatRequirements)).toEqual([[], [phrase]])
      expect(r.materials[1]).toMatchObject({ submissionChannel: channel, selected: !uncertain, relatedTaskTempIds: [r.tasks[1].tempId] })
      const quotes = r.evidence.filter(e => r.materials[1].evidenceIds.includes(e.id)).map(e => e.quote)
      expect(quotes.some(q => q.includes(phrase))).toBe(true)
      expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(uncertain)
    })
  }
  it.each(['由本人', '由学生', '本人', '请同学们', '请学生', '请'])('交件人明确 %s', who => {
    const r = read(start + '4月9日前导师签字，4月12日前' + who + '上传至教学平台。')
    expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', '上传报名表'])
    expect(r.tasks[1].selected).toBe(true)
    expect(r.materials[1].submissionChannel).toBe('教学平台')
  })
  it.each(['', '4月9日前交导师签字，', '4月9日前由导师签字，'])('“由本人”不能成为材料名 %s', phrase => {
    const r = read(start + phrase + '4月12日前由本人交到院办。')
    expect(r.tasks.at(-1)).toMatchObject({ title: '交报名表', selected: true })
    expect(r.materials.at(-1)).toMatchObject({ name: '报名表', submissionChannel: '院办' })
  })
  it('提交被改期至签章日前，必须核对顺序', () => {
    const r = read(start + sign + '，' + finish + '，现改为4月8日。')
    expect(r.tasks[1]).toMatchObject({ title: '交报名表', selected: false })
    expect(r.timePoints[1]).toMatchObject({ selected: false, needsConfirmation: true })
    expect(r.ambiguities.some(a => a.message.includes('签章'))).toBe(true)
  })
  it('交件改晚后附件和签章同属交件', () => {
    const r = read(start + sign + '，' + finish + '，现改为4月14日。报名表须附成绩单。')
    expect(r.tasks[1]).toMatchObject({ title: '交报名表', selected: true })
    expect(r.timePoints[1].normalizedValue).toContain('04-14')
    expect(r.materials.map(m => m.name)).toEqual(['报名表', '报名表', '成绩单'])
    expect(r.materials.map(m => m.formatRequirements)).toEqual([[], [sign], []])
    expect(r.materials.slice(1).every(m => m.relatedTaskTempIds[0] === r.tasks[1].tempId)).toBe(true)
  })
  it('撤销签字不撤销交件', () => {
    const r = read(start + sign + '，' + finish + '，无需导师签字。')
    expect(r.tasks[1]).toMatchObject({ title: '交报名表', selected: true })
    expect(r.materials.map(m => m.formatRequirements)).toEqual([[], []])
  })
  it('整组取消不能留下填写或交件', () => {
    const r = read(start + sign + '，' + finish + '。以上均取消。')
    expect([...r.tasks, ...r.timePoints, ...r.materials].some(k => k.selected)).toBe(false)
  })
  it.each(['由导师上传', '由老师统一上传至教学平台', '由班长交到院办', '由学院统一提交报名表'])('交给其他人办理 %s', tail => {
    const r = read(start + sign + '，4月12日前' + tail + '。')
    expect(r.tasks.map(t => t.title)).toEqual(['填写报名表'])
    expect(r.materials[0].formatRequirements).toContain(sign)
  })
  it.each(['，4月12日前提交成绩单。', '。4月12日前提交成绩单。'])('不转移到其他材料 %s', tail => {
    const r = read(start + sign + tail)
    expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', '提交成绩单'])
    expect(r.materials.map(m => m.formatRequirements)).toEqual([[sign], []])
  })
  it.each(['。', '；', '，另有通知，', '，请等待通知，'])('不跨越不相邻的步骤 %s', sep => {
    const r = read(start + sign + sep + finish + '。')
    expect(r.tasks.some(t => t.title === '交报名表')).toBe(false)
  })
  it('不能借导师的日期给没有明确日期的上传时刻', () => {
    const r = read(start + sign + '，10点前上传至教学平台。')
    expect(r.timePoints.some(p => p.selected && p.normalizedValue?.includes('04-09'))).toBe(false)
  })
  it.each(['由班长提交报名表', '班长交到院办', '班长统一上传至教学平台', '由导师统一交到院办'])('签章后仍由第三人办理 %s', part => {
    const r = read(start + sign + '，4月12日前' + part + '。')
    expect(r.tasks.map(t => t.title)).toEqual(['填写报名表'])
    if (part.includes('班长')) expect(r.ambiguities.some(a => a.message.includes('班长'))).toBe(true)
  })
  it.each(['4月7日前交到院办', '4月6日前提交报名表', '4月8日前递交'])('交件与先签后交的顺序相冲突 %s', part => {
    const r = read(start + sign + '，' + part + '。')
    expect(r.tasks).toHaveLength(2)
    expect(r.tasks[1]).toMatchObject({ actionObject: '报名表', selected: false })
    expect(r.timePoints[1]).toMatchObject({ selected: false, needsConfirmation: true })
    expect(r.ambiguities.some(a => a.message.includes('签章'))).toBe(true)
  })
  it.each(['老师签名', '老师签字', '老师签署'])('同一办理人使用不同签名说法也能撤销 %s', word => {
    const r = read(start + '4月9日前经老师签名，' + finish + '，无需' + word + '。')
    expect(r.tasks[1].selected).toBe(true)
    expect(r.materials[1].formatRequirements).toEqual([])
  })
  it('免去本人签名不影响导师签字', () => {
    const r = read(start + sign + '，' + finish + '，无需本人签名。')
    expect(r.materials[1].formatRequirements).toEqual([sign])
  })
  it('签章和交件明确同日，填写交件仍是两步', () => {
    const r = read(start + '4月7日前经学院盖章，4月7日前交到院办。')
    expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', '交报名表'])
    expect(r.tasks[1].selected).toBe(true)
    expect(r.materials[1].formatRequirements).toEqual(['4月7日前经学院盖章'])
  })
})
