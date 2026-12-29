import { describe, expect, it } from 'vitest'
import { buildLocalRecognition, postProcessRecognition } from './pipeline'
import type { Task } from '../types'
import { isRecognitionResult } from './schema'
import { reviewSelection, tasksOf } from './reviewSelection'
import type { RecognitionResult } from './types'

function read(content: string) {
  return buildLocalRecognition({ content, sourceType: 'text', sourceTitle: '匿名消息', projects: [],
    referenceTime: new Date('2026-03-08T00:00:00Z'), timezone: 'Asia/Shanghai' })
}
function assertLinked(result: RecognitionResult) {
  expect(isRecognitionResult(result)).toBe(true)
  const tasks = tasksOf(result)
  for (const material of result.materials) {
    for (const id of material.relatedTaskTempIds) expect(tasks.find(t => t.tempId === id)?.materialTempIds).toContain(material.tempId)
  }
  for (const time of result.timePoints) {
    for (const id of time.relatedTaskTempIds) expect(tasks.find(t => t.tempId === id)?.timePointTempIds).toContain(time.tempId)
  }
  for (const entry of result.conflicts) {
    for (const id of entry.entityTempIds) expect(tasks.some(t => t.tempId === id)).toBe(true)
  }
}
describe('repeated clauses in the same source', () => {
  it.each(['请提交申请表。', '请于4月10日17点提交申请表。', '未报名的同学，请提交申请表。'])('retains the evidence and one graph for %s', request => {
    const single = read(request)
    const result = read(request + request)
    assertLinked(result)
    expect(tasksOf(result)).toEqual(tasksOf(single))
    expect(result.materials).toEqual(single.materials)
    expect(result.timePoints).toEqual(single.timePoints)
    expect(result.quality.duplicateRisk).toBeGreaterThan(0)
    expect(result.quality.reviewReasons.join('')).toContain('重复')
  })
  it('creates only one activity and its interval for a verbatim resend', () => {
    const request = '请于4月9日14点到16点参加交流会。'
    const result = read(request + request)
    assertLinked(result)
    const selected = reviewSelection(result, [])
    expect(result.events).toHaveLength(1)
    expect(selected.eventTempIds).toHaveLength(1)
    expect(selected.timePointTempIds).toHaveLength(2)
  })
  it('keeps an independent time, even at the same clock reading on a different day', () => {
    const result = read('请于4月10日17点提交申请表。请于4月11日17点提交申请表。')
    assertLinked(result)
    expect(tasksOf(result).map(t => t.selected)).toEqual([true, true])
    expect(result.conflicts).toEqual([])
  })
  it('keeps eligibility changes explicit and does not lose the scoped attachment', () => {
    const result = read('请提交申请表。已获奖的同学，请提交申请表并附上证书。')
    assertLinked(result)
    expect(tasksOf(result).map(t => t.selected)).toEqual([true, false])
    expect(result.materials.find(m => m.name === '证书')?.relatedTaskTempIds).toEqual(['task-2'])
    expect(result.ambiguities.some(a => a.message.includes('已获奖'))).toBe(true)
  })
  it('keeps an added attachment visible and flags a possible duplicate for manual review', () => {
    const result = read('请于4月10日17点提交申请表。请于4月10日17点提交申请表并附上简历。')
    assertLinked(result)
    expect(tasksOf(result)).toHaveLength(2)
    expect(tasksOf(result)[1].materialTempIds).toHaveLength(2)
    expect(result.conflicts.some(c => c.type === 'duplicate' && c.requiresDecision)).toBe(true)
    expect(tasksOf(result).filter(t => t.selected)).toHaveLength(1)
  })
  it('preserves dependencies on a second same-title request', () => {
    const source = '请提交申请表。请领取证书。'
    const result = read(source)
    const [first, later] = tasksOf(result)
    result.standaloneTasks.push({ ...first, tempId: 'another-form', materialTempIds: [] })
    later.dependencyTempIds = ['another-form']
    const processed = postProcessRecognition(result, source)
    assertLinked(processed)
    expect(tasksOf(processed).map(t => t.tempId)).toContain('another-form')
  })
  it('preserves all 20 variations if an earlier task shares the same name, even on a second pass', () => {
    const source = Array.from({ length: 20 }, (_, i) => '请提交申请表并附上材料' + (i + 1) + '。').join('')
    const saved: Task = {
      id: 'existing', title: '提交申请表', category: '课程', deadline: '2026-09-01', estimatedMinutes: 45,
      nextAction: '核对文件', description: '已确认的申请', priority: '中', priorityReason: '手动', status: '进行中',
      materials: [], dependencies: [], riskFlags: [], reminders: [], sourceIds: ['earlier'],
      history: [], createdAt: '2026-08-01T10:00:00+08:00', updatedAt: '2026-08-03T10:00:00+08:00',
    }
    const result = postProcessRecognition(read(source), source, [saved])
    assertLinked(result)
    expect(tasksOf(result)).toHaveLength(20)
    expect(tasksOf(result).some(t => t.selected)).toBe(false)
    expect(result.conflicts).toHaveLength(2)
    expect(result.conflicts.every(c => c.entityTempIds.length === 20)).toBe(true)
    const snapshot = structuredClone(result)
    expect(postProcessRecognition(result, source, [saved])).toEqual(snapshot)
  })
  it('does not preselect two same-name variants after an initial conditional one', () => {
    const result = read('已获奖的同学，请提交申请表并附上证书。请提交申请表。请提交申请表并附上简历。')
    assertLinked(result)
    expect(tasksOf(result).map(t => t.selected)).toEqual([false, true, false])
  })
  it('removes exact repeats before accounting for the maximum number of tasks', () => {
    const result = read('请于4月9日16点提交申请表。'.repeat(22) + '请于4月10日14点领取证书。')
    assertLinked(result)
    expect(tasksOf(result).map(t => t.title)).toEqual(['提交申请表', '领取证书'])
    expect(result.quality.reviewReasons.join('')).not.toContain('上限')
  })
})

describe('相邻的交件强调与独立动作', () => {
  it.each([
    '报告必交', '报告必须交', '报告务必提交', '报告不得不交', '报告不能不交', '报告不可不交', '报告不可以不交',
    '必须交报告', '务必提交报告', '报告 必须 提交',
  ])('保留截止与完整依据，后半句仅强调 %s', emphasis => {
    const source = '请于明天17点前提交报告，' + emphasis
    const r = read(source + '。')
    assertLinked(r)
    expect(tasksOf(r)).toMatchObject([{ title: '提交报告', description: source, selected: true }])
    expect(r.timePoints).toMatchObject([{ normalizedValue: '2026-03-09T17:00:00+08:00', selected: true }])
    expect(r.materials).toMatchObject([{ name: '报告', selected: true }])
    expect(r.evidence.some(e => e.quote === source && r.materials[0].evidenceIds.includes(e.id))).toBe(true)
  })

  it.each(['报告必交', '报告必须交', '报告务必提交', '必须交报告'])('强调在前，截止在后 %s', emphasis => {
    const source = emphasis + '，请于明天17点前提交报告'
    const r = read(source + '。')
    assertLinked(r)
    expect(tasksOf(r)).toMatchObject([{ title: '提交报告', selected: true, description: source }])
    expect(r.timePoints).toMatchObject([{ normalizedValue: '2026-03-09T17:00:00+08:00', selected: true }])
    expect(r.materials.map(m => m.name)).toEqual(['报告'])
  })

  it.each(['报告必须交吗？', '报告是否必须交？', '报告必交？', '必须提交报告吗？'])('后续询问留给用户核对 %s', question => {
    const source = '请于明天17点前提交报告，' + question
    const r = read(source)
    assertLinked(r)
    expect(tasksOf(r)).toMatchObject([{ title: '提交报告', selected: false }])
    expect(r.materials).toMatchObject([{ name: '报告', selected: false }])
    expect(r.timePoints).toMatchObject([{ selected: false }])
    expect(r.ambiguities.some(a => a.field === '提交要求' && a.message.includes('询问'))).toBe(true)
    expect(r.evidence.some(e => e.quote === source)).toBe(true)
    expect(tasksOf(read(question))).toEqual([])
  })

  it.each([
    ['请明天17点前提交报告，后天17点前提交报告', ['提交报告', '提交报告']],
    ['明天提交报告，登记表必交', ['提交报告', '交登记表']],
    ['请打印报告，报告必须交', ['打印报告', '交报告']],
    ['明天17点前提交报告，报告必须上传', ['提交报告', '上传报告']],
    ['明天17点前上传报告，报告必须交', ['上传报告', '交报告']],
    ['请提交报告和申请书，申请书必交', ['提交报告和申请书', '交申请书']],
    ['请提交报告。报告必须交', ['提交报告', '交报告']],
    ['请提交报告，必须交报告和申请表', ['提交报告', '交报告和申请表']],
    ['必须交报告，入围团队请提交报告', ['交报告', '提交报告']],
  ] as const)('日期、事项、对象或人群不同，均保留原建议 %s', (body, names) => {
    const r = read(body + '。')
    assertLinked(r)
    expect(tasksOf(r).map(t => t.title)).toEqual(names)
  })
  it.each(['重新提交', '再次提交', '另交', '可自愿提交'])('保留明确限定的第二次%s', verb => {
    const r = read('报告必交，明天17点前' + verb + '报告。')
    assertLinked(r)
    expect(tasksOf(r)).toHaveLength(2)
    expect(r.timePoints[0].relatedTaskTempIds).toEqual([tasksOf(r)[1].tempId])
  })
  it.each(['请在教务系统提交报告，必须把报告交到学院办公室', '报告必交，未提交的同学明天17点前提交报告'])('保留不同人群和渠道 %s', body => {
    expect(tasksOf(read(body))).toHaveLength(2)
  })
  it('无日期的强调也只保留一项，询问其他材料时不改变原项', () => {
    expect(tasksOf(read('请交报告，报告必交。'))).toMatchObject([{ title: '交报告', selected: true }])
    expect(tasksOf(read('请交报告，报告必须交吗？'))).toMatchObject([{ title: '交报告', selected: false }])
    expect(tasksOf(read('请提交报告，报名表必须交吗？'))).toMatchObject([{ title: '提交报告', selected: true }])
  })
  it.each(['回复', '确认'])('保留明确要求的%s动作', verb => {
    expect(tasksOf(read('请' + verb + '报告是否必须交。'))).toMatchObject([{ title: verb + '报告是否必须交', selected: true }])
  })
  it('后续二选一仍属于唯一的报告', () => {
    const r = read('请于明天17点前提交报告，报告必须交，另附学生证或身份证（二选一）。')
    assertLinked(r)
    expect(tasksOf(r)).toHaveLength(1)
    expect(r.materials.map(m => m.name)).toEqual(['报告', '学生证', '身份证'])
    expect(r.materials.every(m => m.relatedTaskTempIds.join() === tasksOf(r)[0].tempId)).toBe(true)
    expect(r.ambiguities.map(a => a.field)).toContain('材料选择')
  })
  it('后续动作依赖保留项', () => {
    const r = read('报告必交，明天17点前提交报告，再补交图片。')
    assertLinked(r)
    const [report, photo] = tasksOf(r)
    expect(tasksOf(r).map(t => t.title)).toEqual(['提交报告', '补交图片'])
    expect(photo.dependencyTempIds).toEqual([report.tempId])
  })
  it('后续撤销与询问仍有原句可追溯', () => {
    const original = '请于明天17点前提交报告，报告必须交，'
    const cancelled = read(original + '报告不再交。')
    expect(tasksOf(cancelled)).toEqual([])
    expect(cancelled.materials).toEqual([])
    expect(cancelled.timePoints).toEqual([])
    expect(cancelled.evidence.some(e => e.quote === original + '报告不再交')).toBe(true)
    expect(tasksOf(read(original + '报告可以不交吗？'))).toMatchObject([{ selected: false }])
  })
  it.each(['报告格式为PDF', '报告提交渠道为教务系统'])('保留唯一材料关联 %s', field => {
    const r = read('请于明天17点前提交报告，报告必须交，' + field + '。')
    assertLinked(r)
    expect(r.materials).toHaveLength(1)
    expect(r.ambiguities.map(a => a.field)).not.toContain('材料归属')
    expect(JSON.stringify(r.materials[0])).toContain(field.includes('PDF') ? 'PDF' : '教务系统')
  })
  it.each(['上交', '递交'])('倒装句保留完整动词%s，不把字拆入材料名', verb => {
    const single = read('讲义必须' + verb + '。')
    expect(tasksOf(single)).toMatchObject([{ title: verb + '讲义' }])
    expect(single.materials.map(m => m.name)).toEqual(['讲义'])
    const combined = read('讲义必须' + verb + '，请于明天16点前' + verb + '讲义。')
    expect(tasksOf(combined)).toMatchObject([{ title: verb + '讲义' }])
    expect(combined.materials.map(m => m.name)).toEqual(['讲义'])
  })
})
