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
const sign = '4月9日前本人签字'
const delivery = '，4月12日10点前交到院办'
const signature = '签署报名表'
const print = '打印报名表'

describe('签字有独立期限时保留同一表单的每个动作', () => {
  for (const [body, lastTitle, venue] of [['交到院办', '交报名表', '院办'], ['上传至教学平台', '上传报名表', '教学平台'],
    ['提交报名表', '提交报名表', null]] as const) {
    it.each(['签字', '本人签字', '签名', '本人签名', '由本人签字', '请签字', '签字确认', '签署', '签署报名表',
      '签字报名表', '必须签字', '手写签名', '打印并签字'])('独立日期签署后' + body + ' %s', part => {
      const r = read(start + '4月9日9点前' + part + '，4月12日10点前' + body + '。')
      expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', (part.includes('打印') ? '打印并' : '') + signature, lastTitle])
      expect(r.tasks.map(t => t.dependencyTempIds)).toEqual([[], [r.tasks[0].tempId], [r.tasks[1].tempId]])
      expect(r.timePoints.map(p => p.type)).toEqual(['task_deadline', 'task_deadline', 'submission_deadline'])
      expect(r.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-07', '2026-04-09T09:00:00+08:00', '2026-04-12T10:00:00+08:00'])
      expect(r.materials.map(m => m.submissionChannel)).toEqual([null, null, venue])
      expect(r.materials.map(m => m.formatRequirements)).toEqual([[], part.includes('手写') ? [part] : [], []])
      for (const [i, task] of r.tasks.entries()) {
        expect(task).toMatchObject({ selected: true, inferenceLevel: 'explicit', actionObject: '报名表' })
        expect(r.materials[i]).toMatchObject({ selected: true, name: '报名表', relatedTaskTempIds: [task.tempId] })
        expect(r.timePoints[i]).toMatchObject({ selected: true, relatedTaskTempIds: [task.tempId], relatedMaterialTempIds: [r.materials[i].tempId] })
      }
    })
  }
  it.each([true, false])('打印和签字分别定期，签字在前 %s', first => {
    const order = first ? ['本人签字', '打印'] : ['打印', '本人签字']
    const head = start + '4月8日前' + order[0] + '，4月9日前' + order[1]
    const r = read(head + delivery + '并上传至教学平台。')
    expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', ...first ? [signature, print] : [print, signature], '交报名表', '上传报名表'])
    expect(r.tasks.map(t => t.dependencyTempIds)).toEqual([[], [r.tasks[0].tempId], [r.tasks[1].tempId], [r.tasks[2].tempId], [r.tasks[2].tempId]])
    expect(r.timePoints.map(p => p.rawText)).toEqual(['4月7日前', '4月8日前', '4月9日前', '4月12日10点前', '4月12日10点前'])
  })
  it.each(['无需签字', '不必签名', '报名表无需本人签字', '无需签署报名表'])('免签仍需交件 %s', tail => {
    const r = read(start + sign + delivery + '，' + tail + '。')
    expect(r.tasks.map(t => t.selected)).toEqual([true, false, true])
    expect(r.tasks[2].dependencyTempIds).toEqual([r.tasks[0].tempId])
    expect(r.timePoints.map(p => p.selected)).toEqual([true, false, true])
    expect(r.materials.map(p => p.selected)).toEqual([true, false, true])
    expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })
  it('交件改期不改签署期限，整组取消不留下独立日期', () => {
    const r = read(start + sign + delivery + '，改为4月15日前。')
    expect(r.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-07', '2026-04-09', '2026-04-15'])
    const cancelled = read(start + sign + delivery + '。以上均取消。')
    expect(cancelled.tasks.some(t => t.selected)).toBe(false)
    expect(cancelled.materials.some(t => t.selected)).toBe(false)
    expect(cancelled.timePoints.some(t => t.selected)).toBe(false)
  })
  it.each(['无需签字', '班长统一签字', '由导师签字', '导师签字', '可签字', '请确认是否签字', '签字吗？', '签字页', '签字照片', '签字申请表'])('他人、疑问、否定和其他对象不可冒充本人签表 %s', part => {
    const r = read(start + '4月9日前' + part + delivery + '。')
    expect(r.tasks.some(t => t.selected && (t.title === signature || /^(?:签字页|签字吗)$/u.test(t.title)))).toBe(false)
  })
  it.each(['请于4月7日前填写报名表和申请表，4月9日前本人签字', '请于4月7日前填写报名表。4月9日前本人签字',
    '请于4月7日前填写报名表，4月6日前本人签字', '请于4月7日前填写报名表，4月7日前签名'])('多份、跨句或日期关系不明时不擅自关联 %s', text => {
    expect(read(text + delivery + '。').tasks.some(t => t.selected && t.title === signature)).toBe(false)
  })
  it.each(['打印并签字', '签字并打印'])('同日两步只撤销其中一步 %s', part => {
    const phrase = start + '4月9日前' + part + delivery
    const both = read(phrase + '。')
    expect(both.tasks[1].title).toBe(part.startsWith('打印') ? '打印并签署报名表' : '签署并打印报名表')
    for (const [waive, title] of [['无需签字', print], ['报名表无需打印', signature]]) {
      const r = read(phrase + '，' + waive + '。')
      expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', title, '交报名表'])
      expect(r.tasks.every(t => t.selected)).toBe(true)
      expect(r.tasks[2].dependencyTempIds).toEqual([r.tasks[1].tempId])
      expect(r.timePoints[1]).toMatchObject({ normalizedValue: '2026-04-09', selected: true })
      expect(r.evidence.some(e => r.tasks[1].evidenceIds.includes(e.id) && e.quote.includes(waive))).toBe(true)
    }
  })
  it.each(['本人签字', '打印并签字', '打印，4月10日前签名', '本人签字，4月10日前打印'])('后置材料要求只给最终交件 %s', part => {
    const r = read(start + '4月9日前' + part + delivery + '。报名表格式为PDF。报名表须附成绩单。')
    expect(r.ambiguities.some(a => a.field === '材料归属')).toBe(false)
    expect(r.materials.slice(0, -2).every(m => !m.formatRequirements.length)).toBe(true)
    expect(r.materials.at(-2)).toMatchObject({ name: '报名表', formatRequirements: ['PDF'], relatedTaskTempIds: [r.tasks.at(-1)!.tempId] })
    expect(r.materials.at(-1)).toMatchObject({ name: '成绩单', selected: true, relatedTaskTempIds: [r.tasks.at(-1)!.tempId] })
  })
})
