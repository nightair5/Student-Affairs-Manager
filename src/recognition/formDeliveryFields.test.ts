import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewFacts'
import { isRecognitionResult } from './schema'

function read(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名表单通知', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(e => content.includes(e.quote))).toBe(true)
  const tasks = tasksOf(result)
  return { ...result, tasks, titles: tasks.map(t => t.title) }
}

const first = '请于4月7日前填写报名表，4月10日17点前提交'
const last = '请于4月7日前填写，4月10日17点前提交报名表'
const print = '请于4月7日前填写报名表，4月9日前打印，4月10日17点前提交'
const lines = ['报名表格式为PDF', '报名表命名为姓名加学号', '报名表提交渠道：教学平台', '报名表须附成绩单']

describe('同一份表单的交件说明', () => {
  for (const sequence of [first, last, print]) {
    it.each(['。', '，', '\n', '；'])('将交件要求只附到最后一步 ' + sequence + ' %j', sep => {
      const r = read([sequence, ...lines].join(sep) + '。')
      const printing = sequence === print
      expect(r.titles).toEqual(['填写报名表', ...(printing ? ['打印报名表'] : []), '提交报名表'])
      expect(r.ambiguities.filter(a => a.field === '材料归属')).toEqual([])
      expect(r.timePoints.map(p => p.normalizedValue)).toEqual([
        '2026-04-07', ...(printing ? ['2026-04-09'] : []), '2026-04-10T17:00:00+08:00',
      ])
      for (const [i, task] of r.tasks.entries()) {
        const files = r.materials.filter(m => m.relatedTaskTempIds.includes(task.tempId))
        expect(task.selected).toBe(true)
        expect(task.dependencyTempIds).toEqual(i ? [r.tasks[i - 1].tempId] : [])
        expect(task.materialTempIds).toEqual(files.map(m => m.tempId))
        expect(r.timePoints[i].relatedMaterialTempIds).toEqual(task.materialTempIds)
        if (task !== r.tasks.at(-1)) {
          expect(files).toMatchObject([{ name: '报名表', submissionChannel: null, namingRequirements: [], formatRequirements: [] }])
          continue
        }
        expect(files).toMatchObject([
          { name: '报名表', submissionChannel: '教学平台', namingRequirements: ['姓名加学号'], formatRequirements: ['PDF'] },
          { name: '成绩单', submissionChannel: '教学平台', required: true, selected: true },
        ])
        for (const [i, line] of lines.entries()) {
          const file = files[Number(i === 3)]
          expect(r.evidence.some(e => file.evidenceIds.includes(e.id) && e.quote.includes(line))).toBe(true)
        }
      }
    })
    it.each(['报名表须附授权书', '使用校外数据的同学还要随表附授权书', '若使用外部数据，报名表须附授权书'])(
      '具名附件前置或与步骤间隔其他事项 ' + sequence + ' %s', clause => {
        for (const text of [clause + '。' + sequence + '。', sequence + '。4月11日参加分享会。' + clause + '。']) {
          const r = read(text)
          expect(r.titles[0]).toBe('填写报名表')
          expect(r.timePoints[0].normalizedValue).toBe('2026-04-07')
          const handIn = r.tasks.find(t => t.title === '提交报名表')!
          expect(r.materials.find(m => m.name === '授权书')).toMatchObject({
            required: clause.startsWith('报名表'), selected: clause.startsWith('报名表'), relatedTaskTempIds: [handIn.tempId],
          })
        }
      })
    it.each(['报名表须附成绩单', '报名表格式为PDF。报名表文件名为学号', '报名表提交渠道：教学平台'])(
      '后续整组撤回仍有效 ' + sequence + ' %s', clause => {
        const r = read(sequence + '。' + clause + '。以上均取消。')
        expect(r.tasks.some(t => t.selected)).toBe(false)
        expect(r.materials.some(m => m.selected)).toBe(false)
        expect(r.timePoints.some(p => p.selected)).toBe(false)
        expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(true)
      })
    it.each(['报名表格式为PDF？', '报名表文件名为学号吗？', '报名表须附成绩单？', '报名表提交渠道为教学平台吗？'])(
      '问句不能当成事实 ' + sequence + ' %s', question => {
        const r = read(sequence + '。' + question)
        expect(r.titles[0]).toBe('填写报名表')
        expect(r.materials.every(m => m.name === '报名表' && !m.formatRequirements.length
          && !m.namingRequirements.length && !m.submissionChannel)).toBe(true)
        expect(r.ambiguities.some(a => ['材料归属', '提交要求'].includes(a.field))).toBe(true)
      })
  }
  it('地点改动只改交件', () => {
    const r = read(first + '到教务处。报名表提交地点改为学院办公室。')
    expect(r.materials.map(m => m.submissionChannel)).toEqual([null, '学院办公室'])
  })
  it('仍然阻断冲突渠道', () => {
    const r = read(first + '到教务处。报名表提交地点为学院办公室。')
    expect(r.materials.map(m => m.submissionChannel)).toEqual([null, null])
    expect(r.ambiguities.some(a => a.field === '提交渠道')).toBe(true)
  })
  it.each([first + '。请于4月12日前上传报名表。', '请提交报名表。请上传报名表。', first + '。\n\n请提交调研报告。'])(
    '两个交件或不同段落不猜测 %s', text => {
      const r = read(text + '报名表格式为PDF。报名表须附成绩单。')
      expect(r.materials.some(m => m.formatRequirements.length || m.name === '成绩单')).toBe(false)
      expect(r.ambiguities.some(a => a.field === '材料归属')).toBe(true)
    })
})
