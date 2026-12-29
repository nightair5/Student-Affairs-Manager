import { describe, expect, it } from 'vitest'
import { createExtractionDraft } from '../lib/workspace'
import { buildLocalRecognition, recognitionToLegacySuggestions } from './pipeline'
import { tasksOf } from './reviewFacts'
import { reviewPlanInput, toggleReviewMaterial } from './reviewState'
import { isRecognitionResult } from './schema'

const referenceTime = new Date('2026-03-08T08:00:00+08:00')
const task = '请于4月7日前提交报名表'
function read(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名附件通知', projects: [], referenceTime, timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(e => content.includes(e.quote))).toBe(true)
  return { ...result, tasks: tasksOf(result) }
}

describe('附件的建议与免交只修饰附件', () => {
  for (const join of ['，', '并', '。']) {
    it.each(['建议附上', '建议附', '可附上', '可另附', '可以附', '建议另附', '可不附上', '可以不附',
      '酌情附上', '可一并附', '不强制附上', '建议随报名表附', '可随表附上'])('选交' + join + '%s', word => {
      const phrase = word + '成绩单'
      const r = read(task + join + phrase + '。')
      expect(r.tasks).toMatchObject([{ title: '提交报名表', selected: true }])
      expect(r.materials).toMatchObject([{ name: '报名表', required: true, selected: true },
        { name: '成绩单', required: false, selected: false, relatedTaskTempIds: [r.tasks[0].tempId] }])
      expect(r.ambiguities.some(a => ['材料选择', '材料归属'].includes(a.field))).toBe(false)
      expect(r.evidence.some(e => e.quote.includes(phrase) && r.materials[1].evidenceIds.includes(e.id))).toBe(true)
    })
    it.each(['不建议附上', '不再附上', '不必另附', '不得另附', '不需附上', '无需附', '请勿附上', '禁止附上',
      '不建议随表附', '不再随报名表附上'])('免交' + join + '%s', word => {
      const r = read(task + join + word + '成绩单。')
      expect(r.tasks).toMatchObject([{ title: '提交报名表', selected: true }])
      expect(r.materials).toMatchObject([{ name: '报名表', required: true, selected: true }])
    })
  }
  it.each(['报名表建议另附成绩单', '报名表可附上成绩单', '建议随报名表附上成绩单'])('按名称附着而非靠近 %s', clause => {
    const r = read(task + '。4月9日前上传调研报告。' + clause + '。')
    expect(r.tasks.map(t => t.title)).toEqual(['提交报名表', '上传调研报告'])
    const extra = r.materials.find(m => m.name === '成绩单')
    expect(extra).toMatchObject({ selected: false, required: false, relatedTaskTempIds: [r.tasks[0].tempId] })
    expect(r.timePoints[0].relatedMaterialTempIds).toContain(extra!.tempId)
    expect(r.timePoints[1].relatedMaterialTempIds).not.toContain(extra!.tempId)
  })
  it.each(['建议附上', '可另附', '建议随表附上', '报名表可以附'])('附加二选一可先不交，独立任务仍需确认 %s', phrase => {
    const r = read(task + '，' + phrase + '成绩单或在读证明，4月20日前另行提交授权书。')
    expect(r.tasks.map(t => t.title)).toEqual(['提交报名表', '提交授权书'])
    expect(r.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-07', '2026-04-20'])
    expect(r.materials.map(m => m.name)).toEqual(['报名表', '成绩单', '在读证明', '授权书'])
    const draft = createExtractionDraft('source', recognitionToLegacySuggestions(r), referenceTime.toISOString(), r)
    const input = reviewPlanInput(draft, [])
    expect(input.error).toBe('')
    expect(input.selection?.materialTempIds).toEqual([r.materials[0].tempId, r.materials[3].tempId])
    const edited = toggleReviewMaterial(draft, r.materials[1].tempId, true)
    expect(reviewPlanInput(edited, []).selection?.materialTempIds).toContain(r.materials[1].tempId)
    expect(reviewPlanInput(edited, []).selection?.materialTempIds).not.toContain(r.materials[2].tempId)
  })
  it.each(['须附上成绩单', '另附上成绩单', '请附上可行性报告', '另附建议书', '报名表必须附上成绩单'])(
    '必交和材料名中的限定字不能被误改 %s', phrase => {
      const r = read(task + '，' + phrase + '。')
      expect(r.materials[1]).toMatchObject({ name: phrase.replace(/^.*附上?/u, ''), selected: true, required: true })
    })
  it('必交二选一仍然阻止漏交', () => {
    const r = read(task + '，另附成绩单或在读证明。')
    const draft = createExtractionDraft('source', recognitionToLegacySuggestions(r), referenceTime.toISOString(), r)
    expect(reviewPlanInput(draft, []).error).toContain('选一项')
  })
  it.each(['建议附上成绩单吗？', '可另附成绩单？', '建议随表附上成绩单？'])('提问不当作附件 %s', phrase => {
    const r = read(task + '，' + phrase)
    expect(r.materials.map(m => m.name)).toEqual(['报名表'])
    expect(r.ambiguities.length).toBeGreaterThan(0)
  })
  it('不把可选附件当成整组取消的边界', () => {
    const r = read('请于4月7日前填写，4月9日前提交报名表，建议附上成绩单。以上均取消。')
    expect(r.tasks.some(t => t.selected)).toBe(false)
    expect(r.timePoints.some(t => t.selected)).toBe(false)
    expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })
})
describe('附件谓语边界', () => {
  it.each(['不可附上', '不可以附上', '不允许附上', '不可以随表附', '不可随表附', '不允许随报名表附上'])(
    '不强行添加禁止附送的材料 %s', verb => {
      for (const join of ['，', '并']) {
        const r = read(task + join + verb + '成绩单。')
        expect(r.tasks).toMatchObject([{ title: '提交报名表', selected: true }])
        expect(r.materials.map(m => m.name)).toEqual(['报名表'])
      }
    })
  it.each(['必须附上', '须附上', '另附上', '请附上', '建议附上', '建议随表附上', '报名表须附上'])(
    '保留学期限定 %s', prefix => {
      for (const name of ['学期成绩单', '学年成绩单']) {
        const r = read(task + '，' + prefix + name + '。')
        expect(r.materials[1]).toMatchObject({ name: '上' + name, required: !prefix.startsWith('建议') })
      }
    })
  it.each(['必须附上', '必须另附', '需要附上', '应当附上', '必须随表附上'])('明确必交 %s', prefix => {
    const r = read(task + '，' + prefix + '成绩单。')
    expect(r.materials[1]).toMatchObject({ name: '成绩单', selected: true, required: true })
  })
  it.each(['。4月9日参加宣讲会。', '。\n\n'])('没有明确指向时不跨越段落或活动 %s', between => {
    const r = read(task + between + '建议附上成绩单。')
    expect(r.materials.map(m => m.name)).toEqual(['报名表'])
    expect(r.ambiguities.some(a => a.field === '材料归属')).toBe(true)
  })
})
