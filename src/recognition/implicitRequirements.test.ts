import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { validateRecognitionQuality } from './qualityValidator'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function reviewImplicit(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai', projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(ref => content.includes(ref.quotedText ?? ref.quote))).toBe(true)
  return { ...result, tasks: tasksOf(result) }
}

describe('local-only review of nominal requirements', () => {
  it.each([
    ['学生证、借阅登记表是办理所需', '；《馆藏目录》在附件里仅供查询。'],
    ['校友卡和借阅凭证均为办理所需材料', '。'],
    ['实习证明 及 接收函 为办理所需', '，附件《办事指引》只供参考。'],
  ])('quotes the procedure without creating a task or orphan materials for %s', (clause, tail) => {
    const r = reviewImplicit(clause + tail)
    expect(r.sourceSummary.requiresAction).toBe(false)
    expect(r.projectSuggestion).toBeNull()
    expect([r.tasks, r.events, r.timePoints, r.materials]).toEqual([[], [], [], []])
    const note = r.ambiguities.find(a => a.field === '办理材料')
    expect(note?.message).toContain(clause)
    expect(r.quality.needsHumanReview).toBe(true)
    expect(r.quality.reviewReasons).toContain(note?.message)
    expect(r.sourceSummary.actionReason).toBe(note?.message)
    expect(r.evidence.filter(ref => note?.evidenceIds.includes(ref.id)).map(ref => ref.quote)).toEqual([clause])
  })

  it.each([
    '学生证、登记表仅供查询。', '学生证、登记表不是办理所需。', '学生证、登记表是办理所需吗？',
    '学生证、登记表是办理所需；上述材料仅供参考。', '学生证、登记表是办理所需，现已取消。',
    '见附件《学生证和登记表》。', '若已报名，学生证、登记表是办理所需。',
    '学生证或登记表是办理所需。', '学生证、登记表是办理所需；《登记表》仅供查询。',
  ])('does not infer requirements from background, questions or exceptions in %s', source => {
    const r = reviewImplicit(source)
    expect(r.ambiguities.some(a => a.field === '办理材料')).toBe(false)
    expect([r.tasks, r.materials]).toEqual([[], []])
  })

  it.each([
    ['调研图表加方法说明，备注里的时间别忘：9月18日20:30前', ['调研图表', '方法说明'], '9月18日20:30前', '2026-09-18T20:30:00+08:00'],
    ['项目海报 ＋ 策划方案，截止时间： 10 月 2 日 18 点', ['项目海报', '策划方案'], '10 月 2 日 18 点', '2026-10-02T18:00:00+08:00'],
    ['宣传视频和创作说明，最晚10月7日前', ['宣传视频', '创作说明'], '10月7日前', '2026-10-07'],
    ['研究报告、数据图表、来源说明，10月6日之前', ['研究报告', '数据图表', '来源说明'], '10月6日之前', '2026-10-06'],
  ] as const)('links one unselected joint deliverable to its quoted deadline in %s', (quote, names, stamp, normalized) => {
    const r = reviewImplicit(quote + '。')
    expect(r.tasks).toHaveLength(1)
    expect(r.sourceSummary.actionReason).toContain('核对是否需要交付')
    expect(r.quality.needsHumanReview).toBe(true)
    expect(r.quality.reviewReasons).toContain(r.sourceSummary.actionReason)
    const task = r.tasks[0]
    expect(task).toMatchObject({
      actionVerb: '交付', actionObject: names.join('、'), selected: false, inferenceLevel: 'strong_inference',
      description: quote, userConfirmationRequired: true, materialTempIds: r.materials.map(m => m.tempId),
    })
    expect(r.materials.map(m => m.name)).toEqual(names)
    expect(r.materials.every(m => !m.selected && m.relatedTaskTempIds[0] === task.tempId)).toBe(true)
    expect(r.timePoints).toHaveLength(1)
    expect(r.timePoints[0]).toMatchObject({
      type: 'submission_deadline', rawText: stamp, normalizedValue: normalized, relatedTaskTempIds: [task.tempId],
      relatedMaterialTempIds: task.materialTempIds, precision: normalized.includes('T') ? 'exact' : 'date_only',
    })
    expect(task.timePointTempIds).toEqual([r.timePoints[0].tempId])
    for (const entity of [task, ...r.materials, ...r.timePoints]) {
      expect(r.evidence.filter(ref => entity.evidenceIds.includes(ref.id)).map(ref => ref.quote)).toEqual([quote])
    }
    expect(validateRecognitionQuality(r, quote + '。').issues).toEqual([])
  })

  it.each([
    '海报加说明。', '海报，9月30日前。', '海报加说明，9月30日。', '学生证和校园卡，9月30日前。',
    '海报加说明，备注时间：9月30日12点。', '海报加说明，9月30日后。', '海报加说明，截止另行通知。',
    '图表、海报、说明、报告、论文、文稿、方案、摘要、视频、录音、作品、成片、A海报、B海报、C海报、D海报、E海报、F海报、G海报、H海报、I海报，9月30日前。',
    '海报或说明，9月30日前。', '海报加说明，截止时间：2月30日。', '海报加说明，18点前。',
    '海报加说明，9月30日到10月1日前。', '海报加说明，查阅时间：9月30日前。', '海报加说明。\n9月30日前。',
    '海报加说明，9月30日前，仅供查询。', '历年视频和设计说明，截止时间：10月2日。', '海报加说明，9月30日前？',
    '历史海报加活动说明，9月30日前。', '示范海报加设计说明，9月30日前。', '宣传海报加设计说明，9月30日前仅供查询。', '教师设计海报加方法说明，9月30日前。',
    '学院海报加设计说明，9月30日前。', '可选方案及节点说明，截止时间：10月7日。', '海报加海报，9月30日前。',
  ])('does not infer a submission from %s', source => {
    const r = reviewImplicit(source)
    expect([r.tasks, r.events, r.materials, r.timePoints]).toEqual([[], [], [], []])
  })

  it('keeps existing tasks in charge of their original materials', () => {
    const r = reviewImplicit('学生证、登记表是办理所需，请出示学生证并交登记表。')
    expect(r.tasks.map(t => [t.title, t.selected])).toEqual([['出示学生证', true], ['交登记表', true]])
    expect(r.ambiguities.some(a => a.field === '办理材料')).toBe(false)
    const delivery = reviewImplicit('海报加设计说明，9月30日前提交海报和设计说明。')
    expect(delivery.tasks.map(t => [t.title, t.selected])).toEqual([['提交海报和设计说明', true]])
    expect(delivery.materials).toHaveLength(2)
  })
})
