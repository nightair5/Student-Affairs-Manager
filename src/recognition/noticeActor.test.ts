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

describe('notice speakers and the actual actor', () => {
  for (const [source, title] of [
    ['学院统一要求全体同学于3月20日前提交申请表。', '提交申请表'],
    ['学院统一安排所有学生于3月20日前提交申请表。', '提交申请表'],
    ['组委会已通知全体同学于3月20日前上传报告。', '上传报告'],
    ['指导教师要求全体同学于3月20日前提交报告。', '提交报告'],
    ['组委会要求全体同学于3月20日前提交报告至学院办公室。', '提交报告'],
    ['指导教师确认单于3月20日前提交。', '提交指导教师确认单'],
    ['指导教师审核表于3月20日前提交。', '提交指导教师审核表'],
    ['指导教师核对后的报告于3月20日前上传。', '上传指导教师核对后的报告'],
    ['组委会要求全体同学于3月20日前提交指导教师审核表。', '提交指导教师审核表'],
    ['请全体同学于3月20日前提交指导教师意见表。', '提交指导教师意见表'],
    ['请全体同学于3月20日前找指导教师签字。', '找指导教师签字'],
    ['学院要求学生于3月20日前请指导教师签字。', '找指导教师签字'],
    ['请于3月20日前找指导教师签字。', '找指导教师签字'],
    ['全体同学请在3月20日前提交已由指导教师签字的申请表。', '提交已由指导教师签字的申请表'],
    ['学院统一要求全体同学于3月20日前在甲平台提交申请表。', '提交申请表'],
  ]) it('keeps an explicit student request in ' + source, () => {
    const r = recognize(source)
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [[title, true]])
    assert.deepEqual(r.timePoints.map(p => p.normalizedValue), ['2026-03-20'])
    assert.ok(r.evidence.some(e => r.tasks[0].evidenceIds.includes(e.id) && e.quote === source.slice(0, -1)))
    if (source.includes('甲平台')) assert.equal(r.materials[0].submissionChannel, '甲平台')
  })

  for (const [source, title] of [
    ['学院要求入围团队于3月20日前提交申请表。', '提交申请表'],
    ['指导教师提醒入围团队于3月20日前上传海报。', '上传海报'],
    ['组委会要求仅入围团队于3月20日前提交海报。', '提交海报'],
    ['组委会通知入选学生于3月20日前上传海报。', '上传海报'],
    ['3月20日前入围团队请提交海报。', '提交海报'],
    ['学院要求尚未提交报告的同学于3月20日前补交。', '补交报告'],
    ['学院要求未提交报告的同学，请于3月20日前补交。', '补交报告'],
    ['组委会提醒已完成报名的同学于3月20日前上传海报。', '上传海报'],
    ['学院审核通过后请于3月20日前提交申请表。', '提交申请表'],
    ['指导教师审核通过后请于3月20日前提交申请表。', '提交申请表'],
    ['经学院批准后请于3月20日前提交申请表。', '提交申请表'],
    ['请由指导教师确认意见后再于3月20日前提交申请表。', '提交申请表'],
    ['学院要求指导教师审核通过后学生于3月20日前提交申请表。', '提交申请表'],
    ['学院提醒如已提交报告，请于3月20日前上传证明。', '上传证明'],
  ]) it('keeps the restricted audience and its evidence in ' + source, () => {
    const r = recognize(source)
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [[title, false]])
    assert.deepEqual(r.timePoints.map(p => p.normalizedValue), ['2026-03-20'])
    assert.ok(r.materials.every(m => !m.selected))
    assert.ok(r.ambiguities.some(a => a.field === '适用对象'))
    assert.ok(r.evidence.some(e => r.tasks[0].evidenceIds.includes(e.id) && e.quote === source.slice(0, -1)))
  })

  for (const source of [
    '3月20日前由学院提交汇总表。',
    '请于3月20日前由指导教师上传评语表。',
    '3月21日前由组委会上传获奖名单。',
    '指导教师负责于3月21日前上传评语表。',
    '指导教师需于3月21日前确认推荐意见。',
    '学院于3月20日前核对申请表。',
    '组委会要求指导教师于3月20日前上传评语表。',
    '学院要求由组委会在3月20日前提交汇总表。',
    '组委会通知全体同学由指导教师统一上传报告。',
    '学院提醒入围团队无需重复提交报告。',
    '组委会统一提交全体同学的申请表。',
    '学院要求全体同学不要提交报告。',
    '组委会要求入围团队的指导教师于3月20日前提交申请表。',
    '指导教师审核通过后由学院上传答辩名单。',
    '指导教师应于3月20日前签字。',
  ]) it('does not turn a staff assignment or prohibition into a personal task in ' + source, () => {
    const r = recognize(source)
    assert.deepEqual(r.tasks, [])
    assert.deepEqual(r.events, [])
    assert.deepEqual(r.materials, [])
    assert.deepEqual(r.timePoints, [])
  })

  it('switches actor, preserving just the applicable dates and documents', () => {
    const r = recognize('学院要求入围团队于3月20日前提交申请表。指导教师负责于3月21日前上传评语表。全体同学请于3月22日前核对成绩单。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['提交申请表', false], ['核对成绩单', true]])
    assert.deepEqual(r.timePoints.map(p => p.normalizedValue), ['2026-03-20', '2026-03-22'])
    assert.deepEqual(r.materials.map(m => m.name), ['申请表', '成绩单'])
    assert.ok(r.tasks.every(t => !t.description.includes('指导教师')))
  })

  it('keeps general obligations outside the staff clause', () => {
    const r = recognize('3月20日前由学院提交汇总表，3月21日前由组委会上传获奖名单。全体同学3月22日前核对个人信息。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['核对个人信息', true]])
    assert.deepEqual(r.timePoints.map(p => p.normalizedValue), ['2026-03-22'])
  })
})
