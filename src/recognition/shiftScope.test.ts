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

describe('form confirmations for people who changed their schedule', () => {
  for (const [source, audience, title, form] of [
    ['和同学换过值班的，今晚22:00前在表里确认新班次；没换的不动。', '换过值班', '确认新班次', '表'],
    ['今晚22:00截止，只处理换过值班的人：到表里确认新班次，其他同学不用改。', '换过值班', '确认新班次', '表'],
    ['已完成值班调换的学生须于今晚22:00前在登记表确认新班次，未调换者无须操作。', '已完成值班调换', '确认新班次', '登记表'],
    ['换班的同学今晚22:00前去表里点一下新班次哈，没换班就别动。', '换班的同学', '点一下新班次', '表'],
    ['今晚 22:00 截止，调过课的同学请在选课表中核对新课次。', '调过课', '核对新课次', '选课表'],
    ['今晚22点截止，换过值班的同学，请到表里确认新班次。', '换过值班', '确认新班次', '表'],
    ['换过值班的同学，今晚22点截止，请到表里确认新班次。', '换过值班', '确认新班次', '表'],
    ['跟同学换了班的，今晚22点前请到值班表里点击新时段。', '换了班', '点击新时段', '值班表'],
    ['仅限更换过岗位的学生：请于今晚22点前在岗位登记表上确认新岗位。', '更换过岗位', '确认新岗位', '岗位登记表'],
  ]) it('keeps the original words, one linked form and one conditional action in ' + source, () => {
    const r = recognize(source)
    assert.deepEqual(r.tasks.map(task => task.title), [title])
    const [task] = r.tasks
    assert.equal(task.selected, false)
    assert.ok(task.description.includes(audience))
    if (title.startsWith('点一下')) assert.equal(task.actionObject, '新班次')
    assert.deepEqual(r.materials.map(m => m.name), [form])
    const [ref] = r.materials
    assert.equal(ref.selected, false)
    assert.equal(ref.required, false)
    assert.deepEqual(ref.relatedTaskTempIds, [task.tempId])
    assert.deepEqual(task.materialTempIds, [ref.tempId])
    assert.deepEqual(r.timePoints.map(t => [t.type, t.normalizedValue]), [['task_deadline', '2026-08-08T22:00:00+08:00']])
    assert.deepEqual(task.timePointTempIds, [r.timePoints[0].tempId])
    assert.ok(r.evidence.some(e => task.evidenceIds.includes(e.id) && e.quote.includes(audience) && e.quote.includes(form) && e.quote.includes('22')))
    assert.equal(r.ambiguities.filter(a => a.field === '适用对象' && a.message.includes(audience)).length, 1)
  })

  for (const source of [
    '没换班的人可不操作。', '未换的人可不确认新班次。', '没换的不用动。', '未调换值班的人无须在表里确认新班次。', '未换班的人可以不确认新班次。',
    '没换过值班的，可不在表里确认新班次。', '换班的同学不要点一下新班次。', '只处理换过值班的人：登记表仅供参考。',
    '换班的同学，表在群里。', '换班的同学今晚22点前在表里点一下。', '换班的同学无需修改登记表。',
    '换班的同学，老师将于今晚22点在表里确认新班次。', '值班登记表仅供查询。',
  ]) it('does not make a task out of an exemption, reference, or missing object in ' + source, () => {
    const r = recognize(source)
    assert.deepEqual(r.tasks, [])
    assert.deepEqual(r.materials, [])
    assert.deepEqual(r.timePoints, [])
  })

  it('does not claim that a location or navigation instruction is a form name', () => {
    const r = recognize('换班的同学请在群里找到登记表确认新班次。')
    assert.ok(r.materials.every(m => m.name !== '群里找到登记表'))
  })

  it('does not assume a form when the notice only asks for confirmation', () => {
    const r = recognize('和同学换过值班的，今晚22点前确认新班次。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['确认新班次', false]])
    assert.deepEqual(r.materials, [])
  })

  it('does not turn a common instruction into a restricted one', () => {
    const r = recognize('请所有同学于今晚22点前确认新班次。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['确认新班次', true]])
  })

  for (const header of ['今晚22点截止。', '今晚22点截止；', '今晚22点截止，\n', '报告今晚22点截止，', '今晚22点截止，请注意，']) {
    it('does not borrow a deadline from ' + JSON.stringify(header), () => {
      const r = recognize(header + '换班的同学请到表里确认新班次。')
      const task = r.tasks.find(t => t.title === '确认新班次')!
      assert.ok(task)
      assert.equal(task.selected, false)
      assert.deepEqual(task.timePointTempIds, [])
    })
  }
  it('keeps an explicit local time and leaves the next independent task alone', () => {
    const r = recognize('今晚22点截止，换班的同学明天10点前去表里确认新班次；请于明天16点前提交报告。')
    const confirmation = r.tasks.find(t => t.title === '确认新班次')!
    const report = r.tasks.find(t => t.title === '提交报告')!
    assert.equal(confirmation.selected, false)
    assert.equal(report.selected, true)
    assert.deepEqual(r.timePoints.filter(t => t.relatedTaskTempIds.includes(confirmation.tempId)).map(t => t.normalizedValue), ['2026-08-09T10:00:00+08:00'])
    assert.deepEqual(r.timePoints.filter(t => t.relatedTaskTempIds.includes(report.tempId)).map(t => t.normalizedValue), ['2026-08-09T16:00:00+08:00'])
    assert.deepEqual(r.materials.filter(m => m.relatedTaskTempIds.includes(report.tempId)).map(m => m.name), ['报告'])
  })
})
