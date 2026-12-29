import { assert, describe, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { isRecognitionResult } from './schema'

function recognize(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名奖学金申请通知',
    referenceTime: new Date('2026-08-08T08:00:00+08:00'), timezone: 'Asia/Shanghai', projects: [],
  })
  assert.ok(isRecognitionResult(result))
  assert.ok(result.evidence.every(ref => content.includes(ref.quote)))
  const tasks = [...result.standaloneTasks, ...result.milestones.flatMap(stage => stage.tasks)]
  return { ...result, tasks }
}

describe('application materials with an adjacent acceptance deadline', () => {
  for (const [source, subject, required, optional] of [
    ['交换生补录申请材料包括中文成绩单、语言能力证明及个人陈述，获奖证明不作强制要求。申请受理至11月6日16:30。', '交换生补录申请', ['中文成绩单', '语言能力证明', '个人陈述'], ['获奖证明']],
    ['校外住宿申请材料为住宿协议和家长同意书，资格证明可选；申请受理截止时间为11月6日16:30。', '校外住宿申请', ['住宿协议', '家长同意书'], ['资格证明']],
    ['临时补助申请材料：情况说明、家庭收入证明。申请受理到 11 月 6 日 16:30。', '临时补助申请', ['情况说明', '家庭收入证明'], []],
    ['创新基金申请材料包括项目方案。申请受理至11月6日16:30。', '创新基金申请', ['项目方案'], []],
  ] as const) it('keeps the subject and optionality in ' + source, () => {
    const r = recognize(source)
    assert.equal(r.tasks.length, 1)
    const [task] = r.tasks
    assert.equal(task.actionObject, subject)
    assert.ok(['完成', '办理'].includes(task.actionVerb))
    assert.equal(task.inferenceLevel, 'strong_inference')
    assert.equal(task.selected, false)
    assert.equal(task.description, source.slice(0, -1))
    assert.deepEqual(r.materials.filter(m => m.required).map(m => m.name), [...required])
    assert.deepEqual(r.materials.filter(m => !m.required).map(m => m.name), [...optional])
    assert.deepEqual(task.materialTempIds, r.materials.map(m => m.tempId))
    for (const material of r.materials) {
      assert.equal(material.selected, false)
      assert.deepEqual(material.relatedTaskTempIds, [task.tempId])
      assert.ok(r.evidence.some(e => material.evidenceIds.includes(e.id) && e.quote.includes(material.name)))
    }
    assert.deepEqual(r.timePoints.map(t => [t.type, t.normalizedValue]), [['submission_deadline', '2026-11-06T16:30:00+08:00']])
    assert.deepEqual(r.timePoints[0].relatedTaskTempIds, [task.tempId])
    assert.deepEqual(r.timePoints[0].relatedMaterialTempIds, task.materialTempIds)
    assert.deepEqual(task.timePointTempIds, [r.timePoints[0].tempId])
    assert.ok(r.evidence.some(e => task.evidenceIds.includes(e.id) && e.quote.includes(subject) && e.quote.includes('受理')))
  })

  for (const source of [
    '申请受理至11月6日16:30。', '申请受理截止时间为11月6日16:30。',
    '申请材料包括中文成绩单、获奖证明。申请受理至11月6日16:30。',
    '本次申请材料包括中文成绩单。申请受理至11月6日16:30。',
    '材料清单：成绩单、推荐信。申请受理至11月6日16:30。',
    '交换生申请材料包括中文成绩单、个人陈述。',
    '交换生申请材料包括中文成绩单。申请未开放。',
    '交换生申请材料包括中文成绩单。申请已截止。',
    '交换生申请材料包括中文成绩单。申请暂停受理至11月6日。',
    '交换生申请材料包括中文成绩单。申请不再受理至11月6日。',
    '交换生申请材料包括中文成绩单。申请受理时间另行通知。',
    '交换生申请材料仅供参考。申请受理至11月6日16:30。',
    '交换生申请材料包括成绩单，仅供参考。申请受理至11月6日16:30。',
    '交换生申请材料包括示例模板。申请受理至11月6日。',
    '交换生申请材料要求详见通知。申请受理至11月6日。',
    '交换生申请材料包括两项。申请受理至11月6日。',
    '交换生申请材料包括详见附件。申请受理至11月6日。',
    '交换生申请材料包括参考文件。申请受理至11月6日。',
    '通知申请材料包括成绩单。申请受理至11月6日。',
    '交换生申请材料包括成绩单。申请已暂停受理。',
    '交换生申请材料包括成绩单。申请受理至11月6日，现已取消本次申请。',
    '交换生申请材料包括成绩单。申请受理至11月6日。此通知作废。',
    '交换生申请材料包括成绩单。申请受理至11月6日，以上仅供参考。',
    '交换生申请材料包括成绩单。其他事项：申请受理至11月6日16:30。',
    '交换生申请材料包括成绩单。\n申请受理至11月6日16:30。',
    '交换生申请材料包括成绩单，\n申请受理至11月6日16:30。',
    '交换生申请材料包括成绩单。另一个通知。申请受理至11月6日。',
    '交换生申请材料包括成绩单。助学金申请材料包括收入证明。申请受理至11月6日。',
    '交换生申请和助学金申请材料包括成绩单。申请受理至11月6日。',
    '甲项目申请材料包括成绩单、乙项目申请材料包括推荐信。申请受理至11月6日。',
    '甲项目申请材料包括成绩单，乙项目申请材料包括获奖证明可选。申请受理至11月6日。',
    '奖学金与助学金申请材料包括成绩单。申请受理至11月6日。',
    '交换生申请材料包括成绩单。申请受理至11月6日或11月8日。',
  ]) it('does not invent a task or schedule for ' + source, () => {
    const r = recognize(source)
    assert.deepEqual(r.tasks, [])
    assert.deepEqual(r.materials, [])
    assert.deepEqual(r.timePoints, [])
  })

  it('keeps an explicit application selected with its own deadline', () => {
    const r = recognize('补录材料：中文成绩单、语言能力证明、个人陈述；获奖证明可选。请在11月6日16:30前完成交换生补录申请。')
    assert.deepEqual(r.tasks.map(t => [t.actionObject, t.selected]), [['交换生补录申请', true]])
    assert.deepEqual(r.materials.filter(m => !m.required).map(m => m.name), ['获奖证明'])
  })

  it('does not carry an unrelated list into the next submission', () => {
    const r = recognize('交换生申请材料包括个人陈述。另一个通知。申请受理至11月6日。请于11月8日前提交报告。')
    assert.deepEqual(r.tasks.map(t => t.title), ['提交报告'])
    assert.deepEqual(r.materials.map(m => m.name), ['报告'])
    assert.deepEqual(r.timePoints.map(t => t.normalizedValue), ['2026-11-08'])
  })
})
