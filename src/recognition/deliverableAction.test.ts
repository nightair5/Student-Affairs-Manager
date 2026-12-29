import { assert, describe, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { isRecognitionResult } from './schema'

function recognize(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date('2026-08-08T08:00:00+08:00'), timezone: 'Asia/Shanghai', projects: [],
  })
  assert.ok(isRecognitionResult(result))
  assert.ok(result.evidence.every(ref => content.includes(ref.quote)))
  const tasks = [...result.standaloneTasks, ...result.milestones.flatMap(stage => stage.tasks)]
  return { ...result, tasks }
}

describe('a delivery label and its adjacent contents', () => {
  it('uses the named deliverables without changing registration or presentation', () => {
    const source = '校园导视设计赛通知：报名受理至10月3日17:00；作品交付期限为10月18日，交付内容含设计方案及可编辑源文件；入围陈述定于10月27日14:00在设计楼举行。'
    const r = recognize(source)
    assert.equal(r.tasks.length, 2)
    assert.equal(r.events.length, 1)
    const task = r.tasks.find(t => t.actionVerb === '交付')!
    assert.ok(task)
    assert.equal(task.title, '交付设计方案及可编辑源文件')
    assert.equal(task.inferenceLevel, 'strong_inference')
    assert.equal(task.selected, false)
    assert.deepEqual(r.materials.map(m => m.name), ['设计方案', '可编辑源文件'])
    assert.deepEqual(r.timePoints.map(t => [t.type, t.normalizedValue]), [
      ['registration_deadline', '2026-10-03T17:00:00+08:00'],
      ['submission_deadline', '2026-10-18'],
      ['event_start', '2026-10-27T14:00:00+08:00'],
    ])
    assert.deepEqual(task.timePointTempIds, [r.timePoints[1].tempId])
    assert.deepEqual(task.materialTempIds, r.materials.map(m => m.tempId))
    assert.deepEqual(r.timePoints[1].relatedMaterialTempIds, task.materialTempIds)
    assert.ok(r.materials.every(m => m.relatedTaskTempIds.length === 1 && m.relatedTaskTempIds[0] === task.tempId))
  })

  it('keeps OCR ambiguity and verbatim evidence when resolving the generic material label', () => {
    const source = '通 知：田野调查登记材料应于 IO月2I日 I6:OO 前提交，含田野调 查登记 表、保 险凭证。'
    const r = recognize(source)
    assert.deepEqual(r.tasks.map(t => [t.title, t.inferenceLevel]), [['提交田野调查登记表、保险凭证', 'explicit']])
    assert.deepEqual(r.materials.map(m => m.name), ['田野调查登记表', '保险凭证'])
    assert.deepEqual(r.timePoints.map(t => [t.selected, t.needsConfirmation, t.normalizedValue]), [[false, true, null]])
    assert.ok(r.ambiguities.some(a => a.field.includes('截止时间')))
    assert.equal(r.tasks[0].description, source.slice(0, -1))
    assert.ok(r.evidence.some(e => e.quote.includes('田野调 查登记 表、保 险凭证')))
  })

  for (const [source, title] of [
    ['请在10月8日前上传住宿登记材料，包括住宿登记表和个人照片。', '上传住宿登记表和个人照片'],
    ['报告交付期限为10月6日，交付内容为调研报告、访谈记录。', '交付调研报告、访谈记录'],
    ['请在10月8日前提交实习备案材料，含实习备案表、保险凭证。', '提交实习备案表、保险凭证'],
  ]) it('resolves an exhaustive named list for ' + source, () => {
    const r = recognize(source)
    assert.deepEqual(r.tasks.map(t => t.title), [title])
    assert.equal(r.materials.length, 2)
    assert.equal(r.timePoints.length, 1)
  })

  for (const suffix of [
    '含流程图、来源说明', '包括项目方案及源文件', '含登记表或回执单', '含发票、票据等', '含附录说明（可选）',
  ]) it('does not replace a real report with its sections or optional contents in ' + suffix, () => {
    const r = recognize('请于9月1日前提交调研报告，' + suffix + '。')
    assert.deepEqual(r.tasks.map(t => t.title), ['提交调研报告'])
    assert.ok(r.materials.some(m => m.name === '调研报告'))
  })

  for (const suffix of [
    '。含住宿登记表、个人照片', '；含住宿登记表、个人照片', '，\n含住宿登记表、个人照片',
    '，另附住宿登记表、个人照片', '，含住宿登记表或个人照片', '，含住宿登记表、个人照片等',
    '，含住宿登记表、个人照片（可选）', '，含实习协议、保险凭证', '，包括但不限于住宿登记表、个人照片',
    '，注意查收，含住宿登记表、个人照片',
  ]) it('does not assume a different, partial or detached list is exhaustive for ' + suffix, () => {
    const r = recognize('请于9月1日前提交住宿登记材料' + suffix + '。')
    assert.deepEqual(r.tasks.map(t => t.title), ['提交住宿登记材料'])
  })

  it('retains the original condition and does not create an unconditional follow-up', () => {
    const source = '若已入围，请在10月8日前提交实习备案材料，含实习备案表、保险凭证。'
    const r = recognize(source)
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['提交实习备案表、保险凭证', false]])
    assert.ok(r.tasks[0].description.includes('若已入围'))
    assert.ok(r.materials.every(m => !m.selected))
    assert.ok(r.ambiguities.some(a => a.field === '适用对象'))
  })

  it('keeps the explicit act of making a chart with an attached note', () => {
    const r = recognize('制作一张交互图表并附数据来源说明（提交窗口：9月15日20:00前）。')
    assert.deepEqual(r.tasks.map(t => t.title), ['制作交互图表'])
    assert.deepEqual(r.materials.map(m => m.name), ['交互图表', '数据来源说明'])
    assert.equal(r.timePoints[0].normalizedValue, '2026-09-15T20:00:00+08:00')
  })
  it('keeps one joint inferred delivery without inventing separate submission actions', () => {
    const r = recognize('（9月15日20:00前截止）交付内容是交互图表和数据来源说明。')
    assert.deepEqual(r.tasks.map(t => [t.actionVerb, t.selected]), [['交付', false]])
    assert.deepEqual(r.materials.map(m => m.name), ['交互图表', '数据来源说明'])
  })
  it('does not turn a noun phrase and a time note into definite creation and submission tasks', () => {
    const r = recognize('交互图表加数据来源说明，备注里的时间别漏：9月15日20:00前。')
    assert.ok(r.tasks.every(t => !t.selected && t.actionVerb !== '提交' && t.actionVerb !== '制作'))
  })
})
