import { assert, describe, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { isRecognitionResult } from './schema'

function recognize(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai', projects: [],
  })
  assert.ok(isRecognitionResult(result))
  assert.ok(result.evidence.every(ref => content.includes(ref.quote)))
  const tasks = [...result.standaloneTasks, ...result.milestones.flatMap(stage => stage.tasks)]
  return { ...result, tasks }
}

describe('past actions and submission status', () => {
  for (const source of [
    '已完成海报加设计说明，9月30日前仅供查询。',
    '我已提交报告。',
    '申请材料提交完毕，不必再交。',
    '本次报名已经结束。',
    '报名已截止。',
    '报名已于3月8日17点截止。',
    '报名系统已关闭。',
    '论文上传完毕。',
    '模板已提交教务处，9月10日开始公示。',
    '我上周已经完成海报和设计说明。',
    '我已提交报告并上传照片。',
    '我此前已提交报告并上传照片。',
    '我已经于3月8日上传初稿并提交提纲。',
    '申请表已于3月8日上传。',
    '我已于3月7日参加讲座。',
    '昨天已经上传初稿、提交提纲。',
    '已提交申请表的同学无需重复提交。',
  ]) it('keeps completed work out of suggestions in ' + source, () => {
    const result = recognize(source)
    assert.deepEqual(result.tasks, [])
    assert.deepEqual(result.events, [])
    assert.deepEqual(result.materials, [])
    assert.deepEqual(result.timePoints, [])
  })

  it('distinguishes a closed application from the next eligible invitation', () => {
    const r = recognize('报名已结束，未报名同学可以参加讲座。')
    assert.deepEqual(r.tasks, [])
    assert.deepEqual(r.events.map(e => [e.title, e.selected]), [['参加讲座', false]])
  })
  it('keeps new obligations after a closed registration', () => {
    const r = recognize('报名已截止，已报名的同学请于3月20日前提交申请表。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['提交申请表', false]])
    assert.deepEqual(r.timePoints.map(t => t.normalizedValue), ['2026-03-20'])
  })
  it('preserves multiple explicit eligibility conditions on a supplement', () => {
    const r = recognize('已报名但未提交报告的同学请于3月20日前补交。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['补交报告', false]])
    assert.ok(r.tasks[0].description?.includes('已报名但未提交报告'))
  })
  for (const [source, title] of [
    ['昨天已经上传初稿，明天下午交终稿。', '交终稿'],
    ['请确认报名已截止。', '确认报名已截止'],
    ['请在9月8日17:00前将申请表提交完毕。', '提交申请表'],
    ['我已经报名，请确认已提交的申请表。', '确认已提交的申请表'],
    ['我已完成课程论文，3月20日前提交报告。', '提交报告'],
    ['我已提交报告，但老师要求明天重新提交报告。', '提交报告'],
    ['我已上传照片并请在3月20日前提交报告。', '提交报告'],
    ['我已经报名，3月20日14:00参加培训。', '参加培训'],
    ['我已提交报告并于3月20日前上传定稿。', '上传定稿'],
    ['请确认已提交的申请表。', '确认已提交的申请表'],
    ['请核对我已经上传的报告。', '核对我已经上传的报告'],
    ['请于明天前重新提交已上传的报名表。', '提交已上传的报名表'],
    ['请在系统中确认是否已提交报名材料。', '确认是否已提交报名材料'],
    ['请确认报名表已提交。', '确认报名表已提交'],
  ]) it('keeps the active imperative in ' + source, () => {
    const result = recognize(source)
    const active = [...result.tasks, ...result.events]
    assert.deepEqual(active.map(item => item.title), [title])
    assert.equal(active[0].selected, true)
    assert.ok(result.materials.every(m => !/(?:初稿|课程论文)/u.test(m.name)))
    if (source.startsWith('昨天')) assert.deepEqual(result.timePoints.map(t => t.rawText), ['明天下午'])
  })

  for (const [source, title, material] of [
    ['截至3月1日未提交报告的同学，请于3月20日前补交。', '补交报告', '报告'],
    ['3月8日未提交报告的同学请于3月20日前补交。', '补交报告', '报告'],
    ['还未提交报告的同学，请于3月20日前再次提交。', '提交报告', '报告'],
    ['还没提交报名表的同学，请于3月20日前提交申请表。', '提交申请表', '申请表'],
    ['未交实验报告的同学请于3月20日前尽快补交。', '补交实验报告', '实验报告'],
    ['未提交报告的同学请于3月20日前补交。', '补交报告', '报告'],
    ['还没提交报告的同学请在3月20日之前补交。', '补交报告', '报告'],
    ['还没有交报名表的人，3月20日前补交。', '补交报名表', '报名表'],
    ['尚未提交报告者，3月20日前补交。', '补交报告', '报告'],
    ['未提交申请表的同学请在3月20日前补交报名材料。', '补交报名材料', '报名材料'],
    ['没有上传照片的学生，请于3月20日前上传证件照。', '上传证件照', '证件照'],
    ['已提交申请表的同学，请于3月20日前上传收据。', '上传收据', '收据'],
    ['如已提交报告，请于3月20日前上传收据。', '上传收据', '收据'],
    ['已完成报名的同学请于3月20日前提交报名表。', '提交报名表', '报名表'],
  ]) it('limits applicability and binds the actual requested object in ' + source, () => {
    const result = recognize(source)
    assert.deepEqual(result.tasks.map(t => [t.title, t.selected]), [[title, false]])
    const [task] = result.tasks
    assert.ok(result.evidence.some(e => task.evidenceIds.includes(e.id) && e.quote === source.slice(0, -1)))
    assert.deepEqual(result.timePoints.map(t => t.normalizedValue), ['2026-03-20'])
    assert.deepEqual(task.timePointTempIds, result.timePoints.map(t => t.tempId))
    assert.ok(result.materials.every(m => m.name === material && !m.selected))
    if (material === '报告' || material.endsWith('表')) {
      assert.deepEqual(result.materials.map(m => m.name), [material])
      assert.deepEqual(result.materials[0].relatedTaskTempIds, [task.tempId])
      assert.deepEqual(task.materialTempIds, [result.materials[0].tempId])
    }
  })

  for (const source of [
    '已提交报告的同学，请补交。',
    '未上传到平台的同学，请补交。',
    '未提交的同学请于3月20日前补交。',
    '未提交报告或说明的同学请于3月20日前补交。',
    '没有上传照片的同学，暂不需要补交。',
    '未提交报告的同学。',
  ]) it('avoids inventing a missing or ambiguous object in ' + source, () => {
    const result = recognize(source)
    assert.deepEqual(result.tasks, [])
    assert.deepEqual(result.materials, [])
  })

  it('does not date a bare clock using a completed submission', () => {
    const after = recognize('3月8日已提交初稿，18:00前交定稿。')
    assert.deepEqual(after.tasks.map(t => t.title), ['交定稿'])
    assert.deepEqual(after.timePoints.map(t => [t.rawText, t.normalizedValue, t.needsConfirmation]), [['18:00前', null, true]])
  })

  it('retains the same timing and confirmation state for a relative-date event', () => {
    const event = recognize('明天参加培训。')
    const after = recognize('我已经报名，明天参加培训。')
    assert.deepEqual(after.tasks, [])
    assert.deepEqual(after.events, event.events)
    assert.deepEqual(after.timePoints, event.timePoints)
    assert.deepEqual(after.events.map(e => e.title), ['参加培训'])
  })

  it('does not transfer submission status across a sentence boundary', () => {
    const r = recognize('尚未提交报告的同学。请提交申请表。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['提交申请表', true]])
    assert.deepEqual(r.materials.map(m => m.name), ['申请表'])
  })
})
