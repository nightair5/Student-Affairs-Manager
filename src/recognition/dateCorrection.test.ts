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

describe('calendar shifts of a single adjacent deadline', () => {
  function shifted(content: string, timezone = 'Asia/Shanghai') {
    const result = buildLocalRecognition({
      content, sourceType: 'text', sourceTitle: '匿名通知',
      referenceTime: new Date('2027-01-08T04:30:00Z'), timezone, projects: [],
    })
    assert.ok(isRecognitionResult(result))
    assert.ok(result.evidence.every(ref => content.includes(ref.quote)))
    const tasks = [...result.standaloneTasks, ...result.milestones.flatMap(stage => stage.tasks)]
    const changes = result.ambiguities.filter(a => a.field === '原截止时间')
    return { ...result, tasks, changes }
  }

  for (const [before, update, after] of [
    ['4月10日17点', '截止顺延一天', '2027-04-11T17:00:00+08:00'],
    ['4月10日17点', '顺延一天', '2027-04-11T17:00:00+08:00'],
    ['4月10日17点', '提前两天', '2027-04-08T17:00:00+08:00'],
    ['4月30日下午三点半', '截止时间推迟 2 天', '2027-05-02T15:30:00+08:00'],
    ['12月31日', '截止日期顺延一个自然日', '2028-01-01'],
    ['2028年3月1日', '提前1天', '2028-02-29'],
    ['4月30日', '顺延十一天', '2027-05-11'],
  ]) it('uses the original day and clock in ' + before + ' ' + update, () => {
    const source = '请于' + before + '前提交报告，' + update
    const r = shifted(source + '。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['提交报告', true]])
    assert.deepEqual(r.materials.map(m => m.name), ['报告'])
    assert.deepEqual(r.timePoints.map(t => [t.rawText, t.normalizedValue, t.isAllDay]), [[update, after, after.length === 10]])
    assert.deepEqual(r.tasks[0].timePointTempIds, [r.timePoints[0].tempId])
    assert.equal(r.changes.length, 1)
    assert.ok(r.changes[0].message.includes(before) && r.changes[0].message.includes(after.slice(0, 16).replace('T', ' ')))
    const ref = r.evidence.find(e => e.quote === source)
    assert.ok(ref && r.changes[0].evidenceIds.includes(ref.id) && r.timePoints[0].evidenceIds.includes(ref.id))
  })

  it('moves a local calendar day across an offset change without adding 24 hours', () => {
    const r = shifted('请于3月13日17点前提交报告，顺延一天。', 'America/New_York')
    assert.deepEqual(r.timePoints.map(t => t.normalizedValue), ['2027-03-14T17:00:00-04:00'])
  })

  for (const [before, update, zone] of [
    ['4月10日17点', '截止顺延一个工作日'],
    ['4月10日17点', '提前2个工作日'],
    ['4月10日9点至17点', '顺延一天'],
    ['4月10日或4月12日', '顺延一天'],
    ['2月30日17点', '顺延一天'],
    ['10日17点', '顺延一天'],
    ['3月13日02:30', '顺延一天', 'America/New_York'],
    ['11月6日01:30', '顺延一天', 'America/New_York'],
  ]) it('retains the evidence but requests a date for ' + before + ' ' + update, () => {
    const source = '请于' + before + '前提交报告，' + update
    const r = shifted(source + '。', zone)
    assert.deepEqual(r.tasks.map(t => t.title), ['提交报告'])
    assert.ok(r.timePoints.length && r.timePoints.every(t => !t.normalizedValue && !t.selected && t.needsConfirmation))
    assert.ok(r.ambiguities.some(a => a.message.includes('核对') || a.message.includes('待确认')))
    if (update.includes('工作日')) assert.ok(r.ambiguities.some(a => a.message.includes('工作日')))
    if (/或|至/u.test(before)) assert.ok(r.ambiguities.every(a => !a.message.includes('不再生效')))
    assert.ok(r.evidence.some(e => e.quote === source && r.timePoints[0].evidenceIds.includes(e.id)))
  })

  for (const suffix of [
    '，顺延0天。', '，提前两天      ？', '，拟顺延一天。', '，是否提前两天。', '，可以顺延一天吗？', '，顺延一天？', '，并未顺延一天。',
    '，如有冲突可顺延一天。', '，答辩提前两天。', '，提前两天交申请表。', '，若已报名截止顺延一天。',
    '。顺延一天。', '；顺延一天。', '，\n顺延一天。', '，请留意通知，顺延一天。',
  ]) it('does not silently change a due date for ' + JSON.stringify(suffix), () => {
    const r = shifted('请于4月10日17点前提交报告' + suffix)
    const owner = r.tasks.find(t => t.title === '提交报告')
    assert.ok(owner)
    assert.deepEqual(r.timePoints.filter(t => t.relatedTaskTempIds.includes(owner.tempId)).map(t => t.normalizedValue),
      ['2027-04-10T17:00:00+08:00'])
    assert.deepEqual(r.changes, [])
  })
  it('does not promote a tentative original or retime an event as a submission', () => {
    const proposed = shifted('暂定于4月10日17点提交报告，顺延一天。')
    assert.deepEqual(proposed.timePoints.map(t => [t.normalizedValue, t.selected]), [[null, false]])
    const event = shifted('4月10日17点开会，截止顺延一天。')
    assert.deepEqual(event.timePoints.map(t => t.normalizedValue), ['2027-04-10T17:00:00+08:00'])
  })
  it('does not choose between two independent tasks', () => {
    const r = shifted('请于4月10日前提交报告，4月12日前上传讲义，顺延一天。')
    assert.deepEqual(r.timePoints.map(t => t.normalizedValue), ['2027-04-10', '2027-04-12'])
    assert.deepEqual(r.changes, [])
  })

  for (const [chain, value] of [
    ['顺延一天，改到4月15日', '2027-04-15'],
    ['顺延1日，又改到4月15日18点', '2027-04-15T18:00:00+08:00'],
    ['提前两天，截止时间改为4月9日', '2027-04-09'],
    ['顺延一个工作日，现确定为4月14日', '2027-04-14'],
    ['顺延一天，报告截止改到4月15日', '2027-04-15'],
    ['顺延一天，改到4月15日前提交报告', '2027-04-15'],
    ['顺延一天，改到4月15日，再提前至4月13日', '2027-04-13'],
    ['顺延两天，提前至4月11日', '2027-04-11'],
  ]) it('uses the last definite replacement without inheriting a clock in ' + chain, () => {
    const source = '请于4月10日17点前提交报告，' + chain
    const r = shifted(source + '。')
    assert.deepEqual(r.tasks.map(t => t.title), ['提交报告'])
    assert.deepEqual(r.materials.map(m => m.name), ['报告'])
    assert.deepEqual(r.timePoints.map(t => [t.normalizedValue, t.isAllDay]), [[value, value.length === 10]])
    assert.ok(r.changes.some(change => change.message.includes('4月10日')))
    assert.ok(r.evidence.some(e => e.quote === source && r.timePoints[0].evidenceIds.includes(e.id)))
  })

  for (const suffix of ['改到4月15日？', '改到4月15日前提交报告吗？', '未改到4月15日前提交报告。', '是否改到4月15日。', '未改到4月15日。', '拟改到4月15日。', '改到4月15日吗。']) {
    it('does not adopt a question, denial or proposal after an asserted shift in ' + suffix, () => {
      const r = shifted('请于4月10日17点前提交报告，顺延一天，' + suffix)
      assert.deepEqual(r.tasks.map(t => t.title), ['提交报告'])
      assert.deepEqual(r.timePoints.map(t => t.normalizedValue), ['2027-04-11T17:00:00+08:00'])
      assert.ok(r.changes.some(change => change.message.includes('4月10日')))
    })
  }

  for (const chain of [
    '顺延一天，改到4月15日或4月16日', '顺延一天，改到4月15日还是4月16日',
    '顺延一天，提前至4月12日', '顺延一天，改到4月31日', '顺延一天，改到18点',
    '顺延一天，截止时间另行通知', '顺延一天，再顺延两天', '顺延一天，改到4月15日，或4月16日', '顺延一天，改到4月15日，4月16日',
    '顺延一天，改到4月15日，再顺延两天', '顺延一天，改到4月15日，再提前至4月17日',
  ]) it('keeps an unresolved revision chain for review in ' + chain, () => {
    const source = '请于4月10日17点前提交报告，' + chain
    const r = shifted(source + '。')
    assert.deepEqual(r.timePoints.map(t => [t.normalizedValue, t.needsConfirmation, t.selected]), [[null, true, false]])
    assert.ok(r.ambiguities.some(a => a.message.includes('核对')))
    assert.ok(r.evidence.some(e => e.quote === source && r.timePoints[0].evidenceIds.includes(e.id)))
  })

  it('does not assume which old date a change replaced', () => {
    const source = '请于4月10日或4月12日提交报告，顺延一天，改到4月15日'
    const r = shifted(source + '。')
    assert.deepEqual(r.timePoints.map(t => [t.normalizedValue, t.needsConfirmation, t.selected]), [[null, true, false]])
    assert.ok(r.evidence.some(e => e.quote === source && r.timePoints[0].evidenceIds.includes(e.id)))
  })

  for (const prefix of ['', '请于', '另于']) it('keeps both deadlines when followed by an independent timed upload ' + prefix, () => {
    const source = '请于4月10日17点前提交报告，顺延一天'
    const r = shifted(source + '，' + prefix + '4月20日前上传讲义。')
    assert.deepEqual(r.tasks.map(t => t.title), ['提交报告', '上传讲义'])
    assert.deepEqual(r.timePoints.map(t => t.normalizedValue), ['2027-04-11T17:00:00+08:00', '2027-04-20'])
    assert.deepEqual(r.timePoints[0].relatedTaskTempIds, [r.tasks[0].tempId])
    assert.deepEqual(r.timePoints[1].relatedTaskTempIds, [r.tasks[1].tempId])
    assert.ok(r.evidence.some(e => e.quote === source && r.timePoints[0].evidenceIds.includes(e.id)))
  })

  it('does not use a disavowed or hypothetical context as a confirmed shift', () => {
    for (const tail of ['不是正式通知', '这只是个假设', '是否可行', '可能取消']) {
      const r = shifted('请于4月10日17点前提交报告，顺延一天，' + tail + '。')
      assert.ok(!r.timePoints.some(t => t.selected && t.normalizedValue?.startsWith('2027-04-11')))
    }
  })

  it('does not transfer a different subject or a later deadline onto the shifted task', () => {
    const r = shifted('请于4月10日17点前提交报告，顺延一天，答辩改到4月15日，4月20日上传讲义。')
    assert.deepEqual(r.tasks.map(t => t.title), ['提交报告', '上传讲义'])
    assert.deepEqual(r.timePoints.map(t => t.normalizedValue), ['2027-04-11T17:00:00+08:00', '2027-04-15', '2027-04-20'])
    assert.deepEqual(r.timePoints[0].relatedTaskTempIds, [r.tasks[0].tempId])
    assert.deepEqual(r.timePoints[2].relatedTaskTempIds, [r.tasks[1].tempId])
  })
})
