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
