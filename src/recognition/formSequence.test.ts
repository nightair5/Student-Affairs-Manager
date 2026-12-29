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

describe('省略表名时的明确去向和独立打印期限', () => {
  for (const word of ['必须', '务必', '应当', '必', '请', '']) {
    it.each([['交到教务处', '交', '教务处'], ['提交到教学平台', '提交', '教学平台'],
      ['上交至南楼 201', '上交', '南楼 201'], ['上传至课程平台', '上传', '课程平台'], ['提交', '提交', null]])(
      '识别义务词“' + word + '”和%s的对象', (ending, verb, channel) => {
        const clause = '4月10日前' + word + ending
        const text = '请于4月7日前填写报名表，' + clause
        const r = parse(text + '。')
        expect(r.titles).toEqual(['填写报名表', verb + '报名表'])
        expect(r.tasks[1].dependencyTempIds).toEqual([r.tasks[0].tempId])
        expect(r.materials).toMatchObject([{ name: '报名表', submissionChannel: null },
          { name: '报名表', submissionChannel: channel, relatedTaskTempIds: [r.tasks[1].tempId] }])
        expect(r.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-07', '2026-04-10'])
        expect(r.evidence.filter(e => r.materials[1].evidenceIds.includes(e.id)).map(e => e.quote)).toContain(text)
      })
  }
  it.each(['打印', '必须打印', '打印报名表', '请打印报名表'])('只有交件有去向，%s有自己的截止和对象', middle => {
    for (const verb of ['交', '提交', '上交']) {
      const prefix = '请于4月7日前填写报名表，4月9日17点前' + middle
      const text = prefix + '，4月20日9点前必须' + verb + '到教务处'
      const r = parse(text + '。')
      expect(r.titles).toEqual(['填写报名表', '打印报名表', verb + '报名表'])
      expect(r.tasks.map(t => t.description)).toEqual([prefix.split('，')[0], prefix, text])
      expect(r.materials.map(m => m.submissionChannel)).toEqual([null, null, '教务处'])
      expect(r.timePoints.map(p => [p.type, p.normalizedValue])).toEqual([
        ['task_deadline', '2026-04-07'], ['task_deadline', '2026-04-09T17:00:00+08:00'],
        ['submission_deadline', '2026-04-20T09:00:00+08:00'],
      ])
      for (const [i, task] of r.tasks.entries()) {
        expect(task).toMatchObject({ actionObject: '报名表', selected: true, inferenceLevel: 'explicit',
          dependencyTempIds: i ? [r.tasks[i - 1].tempId] : [], materialTempIds: [r.materials[i].tempId] })
        expect(r.timePoints[i]).toMatchObject({ selected: true, relatedTaskTempIds: [task.tempId],
          relatedMaterialTempIds: [r.materials[i].tempId] })
      }
    }
  })
  it.each(['请于4月7日前填写报名表，4月9日前打印，4月20日前提交。',
    '请于4月7日前填好报名表，4月9日前打印，4月20日前提交报名表。',
    '请于4月7日前填写报名表，4月9日前打印，4月20日前交到南楼 201。'])('三步都可核对 %s', content => {
    const r = parse(content)
    expect(r.tasks.map(t => t.actionObject)).toEqual(['报名表', '报名表', '报名表'])
    expect(r.tasks.map(t => t.dependencyTempIds)).toEqual([[], [r.tasks[0].tempId], [r.tasks[1].tempId]])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07', '2026-04-09', '2026-04-20'])
  })
  it.each(['无需打印', '班长负责打印', '可以打印', '请确认是否打印', '打印成绩单', '打印机维修', '打印？'])('不借给不确定或其他打印事项 %s', text => {
    const r = parse('请于4月7日前填写报名表，4月9日前' + text + '，4月20日前交到教务处。')
    expect(r.tasks.some(t => t.selected && t.title === '打印报名表')).toBe(false)
    expect(r.tasks.some(t => t.selected && t.title === '交报名表')).toBe(false)
  })
  it.each(['请勿提交到教学平台', '不必交到教务处', '是否必须上交到教务处？', '交到学院办公室还是教务处？',
    '班长负责提交到教学平台', '必须提交成绩单到教学平台', '请勿上传至课程平台'])('交件对象不可擅自继承 %s', suffix => {
    const r = parse('请于4月7日前填写报名表，4月9日前' + suffix + '。')
    expect(r.tasks.some(t => t.selected && t.actionObject === '报名表' && t.actionVerb !== '填写')).toBe(false)
  })
  it('不会从多个对象或跨句推断打印哪一份', () => {
    for (const text of ['请于4月7日前填写报名表和申请表，4月9日前打印。', '请于4月7日前填写报名表。4月9日前打印。']) {
      expect(parse(text).tasks.some(t => t.actionVerb === '打印' && t.actionObject.includes('报名表'))).toBe(false)
    }
  })
})

describe('整组责任人与仅最后一步的撤回', () => {
  const pair = '请于4月7日前填写报名表，4月20日前交到教务处'
  const three = '请于4月7日前填写报名表，4月9日前打印，4月20日前交到教务处'
  it.each(['以上由班长负责', '以上均由老师负责', '以上均取消', '以上无需学生操作', '以上时间暂定'])('将%s保留在整组依据内', restriction => {
    for (const sequence of [pair, three]) {
      const r = parse(sequence + '。' + restriction + '。')
      expect(r.tasks.some(t => t.selected)).toBe(false)
      expect(r.materials.some(m => m.selected)).toBe(false)
      expect(r.timePoints.some(p => p.selected)).toBe(false)
      expect(r.ambiguities.some(a => a.evidenceIds.some(id => r.evidence.some(e =>
        e.id === id && e.quote.includes(restriction))))).toBe(true)
    }
  })
  it.each(['报名表无需提交', '无需提交', '暂不交'])('只撤回最后的提交要求 %s', tail => {
    const r = parse(three + '，' + tail + '。')
    expect(r.tasks.filter(t => t.selected).map(t => t.title)).toEqual(['填写报名表', '打印报名表'])
    expect(r.timePoints.filter(t => t.selected).map(t => t.normalizedValue)).toEqual(['2026-04-07', '2026-04-09'])
  })
  it.each(['4月20日前由班长交到教务处', '由班长于4月20日前交到教务处', '由老师于4月20日前递交至学院办公室',
    '4月20日前由指导教师交到教务处', '4月20日前由班长提交到教学平台', '4月20日前由辅导员统一交到教务处'])('非学生交件保留前两步 %s', last => {
    const r = parse('请于4月7日前填写报名表，4月9日前打印，' + last + '。')
    expect(r.titles).toEqual(['填写报名表', '打印报名表'])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07', '2026-04-09'])
  })
  it.each(['须附成绩单。以上均取消', '格式为PDF。以上由班长负责', '一式两份。上述均已取消',
    '命名为学号，另附成绩单。以上时间暂定', '格式为PDF，文件名为学号。以上无需学生操作',
    '随表附授权书。以上均已取消', '另附成绩单。上述均取消', '上述均已作废'])('同组的限制跨过已归属要求 %s', tail => {
    for (const sequence of [pair, three]) {
      const r = parse(sequence + '，' + tail + '。')
      expect(r.tasks.some(t => t.selected)).toBe(false)
      expect(r.materials.some(m => m.selected)).toBe(false)
      expect(r.timePoints.some(p => p.selected)).toBe(false)
      expect(r.ambiguities.some(a => a.field === '提交要求' && a.evidenceIds.some(id =>
        r.evidence.some(e => e.id === id && e.quote.includes(tail))))).toBe(true)
    }
  })
  it.each(['无需盖章', '不必签字', '无需手写', '无需另交电子版', '无需上传照片', '无需修改'])('其他豁免不影响交件 %s', tail => {
    for (const [i, sequence] of [pair, three].entries()) {
      const r = parse(sequence + '，报名表' + tail + '。')
      expect(r.tasks.filter(t => t.selected)).toHaveLength(i + 2)
      expect(r.timePoints.filter(t => t.selected)).toHaveLength(i + 2)
    }
  })
  it.each(['报名表无需打印', '不必打印', '无需打印报名表', '报名表不用打印'])('免打印不阻塞交件 %s', tail => {
    const r = parse(three + '，' + tail + '。')
    const selected = r.tasks.filter(t => t.selected)
    expect(selected.map(t => t.title)).toEqual(['填写报名表', '交报名表'])
    expect(selected[1].dependencyTempIds).toEqual([selected[0].tempId])
    expect(r.timePoints.filter(p => p.selected).map(p => p.normalizedValue)).toEqual(['2026-04-07', '2026-04-20'])
    expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })
  it('提交要求与后置疑问只作用于交件', () => {
    const r = parse(three + '，格式为PDF，命名为学号，须附成绩单？')
    expect(r.materials.map(m => [m.name, m.formatRequirements, m.namingRequirements])).toEqual([
      ['报名表', [], []], ['报名表', [], []], ['报名表', ['PDF'], ['学号']],
    ])
    expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })
  it('新任务后的取消不越界', () => {
    const r = parse(three + '，格式为PDF。请打印成绩单。以上均取消。')
    expect(r.tasks.filter(t => t.selected && t.actionObject === '报名表')).toHaveLength(3)
  })
  it.each(['改为4月30日前提交报名表', '改为4月30日前交到教务处', '交件时间改为4月30日',
    '提交日期调整为4月30日', '延期至4月30日', '现改为4月30日', '改为4月30日前提交',
    '改为4月30日前交到学院办公室', '改为4月27日，现调整为4月30日'])('只更正最后一步的期限 %s', revision => {
    for (const sequence of [pair, three]) {
      const r = parse(sequence + '，' + revision + '。')
      const printing = sequence === three
      expect(r.titles).toEqual(['填写报名表', ...(printing ? ['打印报名表'] : []), '交报名表'])
      expect(r.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-07', ...(printing ? ['2026-04-09'] : []), '2026-04-30'])
      expect(r.tasks.every(t => t.selected)).toBe(true)
      expect(r.tasks.at(-1)?.dependencyTempIds).toEqual([r.tasks.at(-2)?.tempId])
      expect(r.materials.at(-1)?.submissionChannel).toBe(revision.includes('学院办公室') ? '学院办公室' : '教务处')
      expect(r.ambiguities.some(a => a.field === '原截止时间' && a.message.includes('4月20日'))).toBe(true)
      const point = r.timePoints.at(-1)!
      expect(r.evidence.some(e => point.evidenceIds.includes(e.id) && e.quote.includes('4月30日'))).toBe(true)
    }
  })
  it.each(['改为4月30日吗？', '可能改为4月30日', '尚未改为4月30日', '改为4月30日前提交报名表？'])('提问或推测不覆盖截止 %s', change => {
    const r = parse(three + '，' + change + '。')
    expect(r.timePoints.filter(t => t.selected).map(t => t.normalizedValue)).toEqual(['2026-04-07', '2026-04-09', '2026-04-20'])
    expect(r.tasks.filter(t => t.selected)).toHaveLength(3)
  })
  it.each(['改为4月8日前提交报名表', '提前到4月30日', '改为4月8日'])('交件不能排在打印之前或与方向矛盾 %s', change => {
    const r = parse(three + '，' + change + '。')
    expect(r.timePoints.filter(p => p.selected && p.normalizedValue).map(p => p.normalizedValue)).toEqual(['2026-04-07', '2026-04-09'])
    expect(r.ambiguities.length).toBeGreaterThan(0)
  })
  it('交件对象改变时不重复安排原交件', () => {
    const r = parse(three + '，改为4月30日前提交成绩单。')
    expect(r.tasks.filter(t => t.selected && t.title === '交报名表')).toHaveLength(0)
    expect(r.tasks.some(t => t.title === '提交成绩单')).toBe(true)
    expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })
  it('另一项的改期保留独立交件', () => {
    const r = parse(three + '，成绩单改为4月30日前提交。')
    expect(r.tasks.filter(t => t.selected && t.title === '交报名表')).toHaveLength(1)
    expect(r.timePoints.find(p => p.normalizedValue === '2026-04-20')?.selected).toBe(true)
  })
  it.each(['。照片无需提交', '，成绩单无需提交', '。班长负责通知大家', '。以上为办理流程'])('保留明确交件 %s', other => {
    expect(parse(three + other + '。').tasks.filter(t => t.selected)).toHaveLength(3)
  })
  it.each(['以上是办理流程', '以上内容为本次申请步骤', '以下为报名要求', '上述就是提交说明'])('说明性短句不会新增动作 %s', line => {
    expect(parse(line + '。请于4月10日前提交登记表。').titles).toEqual(['提交登记表'])
    expect(parse('请于4月10日前核对办理流程。').titles).toEqual(['核对办理流程'])
  })
})
