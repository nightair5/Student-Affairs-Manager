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

describe('corrected dates retain evidence without scheduling superseded times', () => {
  for (const [source, other] of [
    ['实践报告原收件日为9月20日，现更正为9月23日18:00，其他材料9月26日前交。', '其他材料'],
    ['其他材料仍在9月26日前交。注意：实践报告不是9月20日了，改到9月23日18:00。', '其他材料'],
    ['更正通知：实践报告截止由9月20日调整至9月23日18:00；其余材料截止保持9月26日。', '其余材料'],
    ['实践报告延期啦，原来9月20日，现在是9月23日18:00；别的材料还是9月26日前。', '别的材料'],
  ]) it('keeps both subjects in ' + source, () => {
    const result = recognize(source)
    assert.equal(result.tasks.length, 2)
    assert.equal(result.timePoints.length, 2)
    assert.deepEqual(result.materials.map(m => m.name).sort(), ['实践报告', other].sort())
    for (const [name, value] of [['实践报告', '2026-09-23T18:00:00+08:00'], [other, '2026-09-26']]) {
      const task = result.tasks.find(t => t.actionObject === name)!
      assert.ok(task)
      const times = result.timePoints.filter(t => t.relatedTaskTempIds.includes(task.tempId))
      assert.deepEqual(times.map(t => [t.type, t.normalizedValue]), [['submission_deadline', value]])
      assert.deepEqual(task.timePointTempIds, [times[0].tempId])
      assert.deepEqual(task.materialTempIds, result.materials.filter(m => m.name === name).map(m => m.tempId))
    }
    const change = result.ambiguities.filter(a => a.field === '原截止时间')
    assert.equal(change.length, 1)
    assert.match(change[0].message, /9月20日.*不再生效.*9月23日18:00/u)
    assert.ok(result.evidence.some(e => change[0].evidenceIds.includes(e.id)
      && e.quote.includes('实践报告') && e.quote.includes('9月20日') && e.quote.includes('9月23日18:00')))
  })

  for (const [source, value] of [
    ['摘要报告原定9月18日，现提前至9月16日12:30。', '2026-09-16T12:30:00+08:00'],
    ['实验报告截止由9月20日延长至9月23日，再提前至9月21日。', '2026-09-21'],
    ['课程报告截止时间由9月1日调整至9月3日又改到9月2日。', '2026-09-02'],
    ['请于9月8日前提交初稿，现改到9月10日。', '2026-09-10'],
    ['调查报告延期，原定 9 月 23 日，现调整为 9 月 25 日下午三点。', '2026-09-25T15:00:00+08:00'],
    ['初稿提交截止由9月5日13:00调整至16:00。', '2026-09-05T16:00:00+08:00'],
  ]) it('uses the final effective statement, even for an earlier date in ' + source, () => {
    const result = recognize(source)
    assert.equal(result.tasks.length, 1)
    assert.deepEqual(result.timePoints.map(t => t.normalizedValue), [value])
    assert.equal(result.ambiguities.filter(a => a.field === '原截止时间').length, 1)
  })

  for (const source of [
    '请在9月8日前提交申请表，申请表截止时间改至9月10日。',
    '申请表原收件日为9月8日，申请表现更正为9月10日。',
    '申请表截止改为9月10日，原定9月8日。',
  ]) it('keeps only one effective time when the subject or stale date is repeated in ' + source, () => {
    const result = recognize(source)
    assert.deepEqual(result.tasks.map(t => t.actionObject), ['申请表'])
    assert.deepEqual(result.timePoints.map(t => t.normalizedValue), ['2026-09-10'])
    assert.ok(result.ambiguities.some(a => a.field === '原截止时间' && a.message.includes('9月8日')))
  })

  it('does not claim to know the old date when only the new one appears', () => {
    const result = recognize('调查报告延期啦，现在是9月23日18:00。')
    assert.deepEqual(result.tasks.map(t => t.actionObject), ['调查报告'])
    assert.deepEqual(result.timePoints.map(t => t.normalizedValue), ['2026-09-23T18:00:00+08:00'])
    assert.ok(result.ambiguities.every(a => a.field !== '原截止时间'))
  })

  it('keeps a separately named change independent', () => {
    const result = recognize('请于9月8日前提交调查报告，课程答辩由9月10日改至9月17日。')
    assert.deepEqual(result.tasks.map(t => t.actionObject), ['调查报告'])
    assert.deepEqual(result.timePoints.map(t => t.normalizedValue), ['2026-09-08', '2026-09-17'])
    assert.deepEqual(result.ambiguities.map(a => a.field), ['原活动时间'])
  })

  it('does not silently retain a superseded date while waiting for the new date', () => {
    const result = recognize('作品提交截止原定9月8日，现延期，具体时间另行通知。')
    assert.equal(result.tasks.length, 1)
    assert.ok(result.timePoints.every(t => !t.normalizedValue && !t.selected))
    assert.ok(result.ambiguities.some(a => a.field === '原截止时间' && a.message.includes('待确认')))
  })

  it('keeps changed event dates separate from submission deadlines', () => {
    const result = recognize('9月15日前交作品。课程答辩原定于9月18日，现调整为9月21日9:00。')
    assert.equal(result.tasks.length, 1)
    assert.deepEqual(result.events.map(event => event.title), ['课程答辩'])
    assert.deepEqual(result.timePoints.map(t => [t.type, t.normalizedValue]), [
      ['submission_deadline', '2026-09-15'], ['event_start', '2026-09-21T09:00:00+08:00'],
    ])
    assert.deepEqual(result.ambiguities.map(a => a.field), ['原活动时间'])
  })

  for (const separator of ['。', '\n', '，\n', '；此外，', '，注意查收，']) {
    it('never applies an orphan revision across ' + JSON.stringify(separator), () => {
      const result = recognize('请于9月5日前提交申请表' + separator + '现改到9月22日。')
      assert.deepEqual(result.tasks.map(t => t.title), ['提交申请表'])
      assert.deepEqual(result.timePoints.map(t => t.normalizedValue), ['2026-09-05'])
      assert.equal(result.ambiguities.filter(a => a.field === '原截止时间').length, 0)
    })
  }
  for (const text of ['格式改为PDF', '文件名称改为学号', '未改到9月22日', '发放时间调整至9月25日']) {
    it('does not steal a separate instruction in ' + text, () => {
      const result = recognize('请于9月5日前提交申请表，' + text + '。')
      const owner = result.tasks.find(t => t.title === '提交申请表')!
      assert.ok(owner)
      assert.deepEqual(result.timePoints.filter(t => t.relatedTaskTempIds.includes(owner.tempId)).map(t => t.normalizedValue), ['2026-09-05'])
      assert.equal(result.ambiguities.filter(a => a.field === '原截止时间').length, 0)
    })
  }
})
