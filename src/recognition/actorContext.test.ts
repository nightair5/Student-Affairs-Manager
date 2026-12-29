import { assert, describe, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { reviewAudience } from './reviewAudience'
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


function inspect(source: string) {
  const result = recognize(source)
  function quoted(ids: string[]) {
    return result.evidence.filter(e => ids.includes(e.id)).map(e => e.quote)
  }
  function checkScope(title: string, scope: string) {
    const item = [...result.tasks, ...result.events].find(t => t.title === title)
    assert.ok(item)
    assert.equal(item.selected, false)
    assert.ok(quoted(item.evidenceIds).some(q => q.includes(scope)))
    assert.ok(result.ambiguities.some(a => a.field === '适用对象' && a.message.includes(scope)
      && quoted(a.evidenceIds).some(q => q.includes(scope)) && a.evidenceIds.some(id => item.evidenceIds.includes(id))))
  }
  const selected = result.tasks.filter(t => t.selected).map(t => t.title)
  return { ...result, checkScope, quoted, selected }
}

describe('limited audience scope and shifts of responsibility', () => {
  it('keeps each numbered list with its own heading and evidences both the role and action', () => {
    const r = inspect('分工如下：\n组委会：\n1. 3月16日前上传汇总表。\n2. 3月17日前提交评审记录。\n入围团队：\n1. 3月20日前提交作品。\n2. 3月21日前上传海报。\n全体同学：\n1. 3月22日前核对成绩单。')
    assert.deepEqual(r.tasks.map(t => t.title), ['提交作品', '上传海报', '核对成绩单'])
    assert.deepEqual(r.selected, ['核对成绩单'])
    assert.deepEqual(r.timePoints.map(p => p.normalizedValue), ['2026-03-20', '2026-03-21', '2026-03-22'])
    assert.deepEqual(r.materials.map(m => [m.name, m.selected]), [['作品', false], ['海报', false], ['成绩单', true]])
    for (const task of r.tasks) {
      const evidence = r.quoted(task.evidenceIds)
      assert.ok(evidence.some(q => q.includes(task.title)))
      assert.ok(evidence.includes(task.selected ? '全体同学：' : '入围团队：'))
      if (!task.selected) r.checkScope(task.title, '入围团队')
    }
  })

  for (const source of [
    '入围团队请于3月20日前提交作品，并于3月21日前上传海报。全体同学请于3月22日前核对成绩单。',
    '入围团队请于3月20日前提交作品，3月21日前上传海报。全体同学请于3月22日前核对成绩单。',
    '入围团队请于3月20日前提交作品并于3月21日前上传海报。全体同学请于3月22日前核对成绩单。',
    '学院要求入围团队于3月20日前提交作品，并于3月21日前上传海报。全体同学请于3月22日前核对成绩单。',
    '入围团队，3月20日前提交作品，3月21日前上传海报。全体同学请于3月22日前核对成绩单。',
    '仅限入围团队：\n（1）3月20日前提交作品。\n（2）3月21日前上传海报。\n全体同学请于3月22日前核对成绩单。',
  ]) it('carries a restriction through the list with separate deadlines in ' + source, () => {
    const r = inspect(source)
    assert.deepEqual(r.selected, ['核对成绩单'])
    r.checkScope('提交作品', '入围团队')
    r.checkScope('上传海报', '入围团队')
    assert.deepEqual(r.timePoints.map(p => p.normalizedValue), ['2026-03-20', '2026-03-21', '2026-03-22'])
    assert.ok(r.tasks.every((t, i) => t.timePointTempIds[0] === r.timePoints[i].tempId))
  })

  for (const prefix of [
    '组委会将于3月15日提交汇总表，并于3月16日上传名单。',
    '组委会将于3月15日提交汇总表并于3月16日上传名单。',
    '工作人员负责收集作品，3月16日前上传汇总表。',
    '工作人员请于3月15日前上传汇总表，并于3月16日前提交名单。',
    '指导教师负责核对成绩单，并于3月16日前提交评语表。',
    '组委会：\n- 3月15日前提交汇总表。\n- 3月16日前上传名单。\n',
    '组委会：\n1. 3月15日前上传名单。\n\n',
  ]) it('limits staff responsibility in ' + prefix, () => {
    const r = inspect(prefix + '全体同学请于3月22日前核对个人信息。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['核对个人信息', true]])
    assert.deepEqual(r.timePoints.map(p => p.normalizedValue), ['2026-03-22'])
    assert.ok(r.materials.every(m => !/汇总表|名单|评语表/u.test(m.name)))
  })

  for (const source of [
    '若入围，另行通知；所有学生请于5月11日前提交回执单。',
    '入围团队请提交海报，并请全体同学于5月11日前提交回执单。',
    '入围团队请提交海报并请全体同学于5月11日前提交回执单。',
    '工作人员负责提交汇总表，请于5月11日前提交回执单。',
    '工作人员负责提交汇总表，所有学生请于5月11日前提交回执单。',
    '入围团队请提交海报，所有人请于5月11日前提交回执单。',
    '入围团队请提交海报，大家请于5月11日前提交回执单。',
    '指导教师负责签字，随后学生请于5月11日前提交回执单。',
    '组委会：\n1. 上传评审记录。\n请于5月11日前提交回执单。',
    '组委会：\n1. 上传评审记录。\n\n1. 请于5月11日前提交回执单。',
    '若入围，另行通知。请于5月11日前提交回执单。',
  ]) it('ends a prior role on a new subject or standalone directive in ' + source, () => {
    const r = inspect(source)
    assert.deepEqual(r.selected, ['提交回执单'])
    const receipt = r.tasks.find(t => t.title === '提交回执单')
    assert.ok(receipt)
    assert.deepEqual(r.timePoints.filter(p => receipt.timePointTempIds.includes(p.tempId)).map(p => p.normalizedValue), ['2026-05-11'])
    assert.ok(!r.quoted(receipt.evidenceIds).some(e => /入围|组委会|工作人员/u.test(e)))
  })

  it('carries a premise through a pending event to its task', () => {
    const r = inspect('如入围，答辩时间另行通知，届时请提交回执单。')
    assert.deepEqual(r.tasks.map(t => t.title), ['提交回执单'])
    assert.deepEqual(r.events.map(e => e.title), ['答辩'])
    r.checkScope('答辩', '如入围')
    r.checkScope('提交回执单', '如入围')
    assert.deepEqual(r.tasks[0].timePointTempIds, [])
    assert.ok(r.materials.every(m => !m.selected))
  })

  it('does not turn a prior office into the owner of the student action after a pending announcement', () => {
    const r = inspect('若入围，组委会将另行通知，届时请上传海报。')
    r.checkScope('上传海报', '若入围')
    assert.deepEqual(r.tasks.map(t => t.title), ['上传海报'])
  })

  it('gives two distinct audiences separate evidence', () => {
    const r = inspect('入围团队请提交海报，未入围团队请提交说明。')
    r.checkScope('提交海报', '入围团队')
    r.checkScope('提交说明', '未入围团队')
    assert.ok(!r.tasks[1].description.includes('提交海报'))
  })

  it('prefers an explicit actor to a heading and returns to that heading for the next bullet', () => {
    const r = inspect('组委会：\n1. 提交汇总表。\n2. 全体同学请确认个人信息。\n3. 上传名单。\n入围团队：\n1. 指导教师负责提交评语表。\n2. 上传海报。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['确认个人信息', true], ['上传海报', false]])
    r.checkScope('上传海报', '入围团队')
  })
})

describe('restrictions following the action', () => {
  for (const [prefix, title] of [
    ['3月18日14点参加答辩', '参加答辩'], ['3月18日前上传答辩稿', '上传答辩稿'],
    ['陈述安排在3月18日14点报告厅', '陈述'],
  ]) it('keeps the trailing audience on ' + title, () => {
    const r = inspect(prefix + '，仅限入围团队；3月20日前提交回执单。')
    r.checkScope(title, '仅限入围团队')
    assert.deepEqual(r.selected, ['提交回执单'])
    assert.equal(r.timePoints.length, 2)
  })
  it('keeps a separate role heading with its own numbered list', () => {
    const r = inspect('3月16日前提交报名表，仅限入围团队：\n1. 3月18日前提交海报。')
    r.checkScope('提交海报', '仅限入围团队')
    assert.deepEqual(r.selected, ['提交报名表'])
  })
})

it('shows the corresponding action in every row sharing an audience heading', () => {
  const result = inspect('入围团队：\n1. 3月16日12点前提交作品。\n2. 3月17日13点前上传海报。\n3. 3月18日14点参加答辩。\n全体同学：\n1. 3月19日前核对成绩单。')
  assert.deepEqual(result.selected, ['核对成绩单'])
  const rows = [...result.tasks, ...result.events]
  assert.equal(rows.length, 4)
  for (const row of rows) {
    const message = reviewAudience(result, row.evidenceIds)
    if (row.selected) assert.isUndefined(message)
    else {
      assert.include(message, '入围团队')
      assert.include(message, row.title)
      assert.notInclude(message, '： · ')
      assert.include(message, '“入围团队”')
    }
  }
})
