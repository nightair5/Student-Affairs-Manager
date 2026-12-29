import { assert, describe, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import type { Task } from '../types'
import { isRecognitionResult } from './schema'
import { remainingWarnings } from './reviewWarnings'

function recognize(content: string, tasksOnFile: Task[] = []) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date('2026-08-08T08:00:00+08:00'), timezone: 'Asia/Shanghai', projects: [], tasks: tasksOnFile,
  })
  assert.ok(isRecognitionResult(result))
  assert.ok(result.evidence.every(ref => content.includes(ref.quote)))
  const tasks = [...result.standaloneTasks, ...result.milestones.flatMap(stage => stage.tasks)]
  return { ...result, tasks, notes: result.ambiguities.filter(a => a.field === '取消说明') }
}

describe('immediate and unambiguous withdrawals in one notice', () => {
  for (const source of [
    '请于9月1日前提交实习报告，现已取消。',
    '请提交实习报告，现已取消。',
    '请提交实习报告，无需再提交。',
    '9月1日14:00至16:00参加交流会，现已取消。',
    '请于9月1日前提交实习报告，该项要求已取消。',
    '9月1日上午9点参加说明会，现已取消。',
    '9月1日上午9点参加说明会，说明会已取消。',
    '9月1日9点在东门集合，原定集合已作废。',
    '请在9月8日17:00前上传调查问卷，不再需要提交。',
    '请在9月8日17:00前提交调查问卷，不再需要提交。',
    '请在9月8日17:00前提交调查问卷，不再需要提交调查问卷。',
    '请于9月1日前提交报告，报告提交已取消。',
    '请于9月1日前提交报告，原定9月1日提交报告已作废。',
    '请于9月1日前提交报告，原定9月1日的提交要求已作废。',
  ]) it('omits a withdrawn suggestion but retains a citable explanation in ' + source, () => {
    const r = recognize(source)
    assert.deepEqual([r.tasks, r.materials, r.events, r.timePoints], [[], [], [], []])
    assert.equal(r.sourceSummary.requiresAction, false)
    assert.equal(r.notes.length, 1)
    assert.ok(r.evidence.some(e => r.notes[0].evidenceIds.includes(e.id) && e.quote === source.slice(0, -1)))
    assert.match(r.notes[0].message, /取消|作废|不再需要/u)
  })

  for (const suffix of [
    '。现已取消', '；现已取消', '，\n现已取消', '，请留意通知，现已取消',
    '，现已取消答辩', '，不再需要提交纸质版', '，问卷提交已取消', '，原定9月10日答辩已作废',
    '，若未入选则不再需要提交', '，不再需要上传照片', '，原定9月2日提交报告已作废',
    '，尚未取消', '，没有取消', '，可能取消', '，如有冲突可取消', '，已取消报名资格',
    '，现场签到已取消', '，原定9月1日的签字环节已作废',
  ]) it('keeps an independent obligation in ' + JSON.stringify(suffix), () => {
    const r = recognize('请于9月1日前提交报告' + suffix + '。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['提交报告', true]])
    assert.deepEqual(r.timePoints.map(t => t.normalizedValue), ['2026-09-01'])
    assert.equal(r.notes.length, 0)
  })

  for (const suffix of ['现已取消签到', '原定9月1日的交流环节已取消', '无须再提交报告', '不再需要提交申请表']) {
    it('does not withdraw a meeting when a separate step changes in ' + suffix, () => {
      const r = recognize('9月1日上午9点参加说明会，' + suffix + '。')
      assert.deepEqual(r.events.map(e => [e.title, e.selected]), [['参加说明会', true]])
      assert.equal(r.tasks.length, 0)
      assert.equal(r.notes.length, 0)
    })
  }

  for (const suffix of ['原截止时间已作废', '原定9月1日已作废', '原定时间作废']) {
    it('keeps the task but not an invalidated deadline in ' + suffix, () => {
      const r = recognize('请在9月1日前提交报告，' + suffix + '。')
      assert.deepEqual(r.tasks.map(t => [t.title, t.selected, t.timePointTempIds]), [['提交报告', false, []]])
      assert.equal(r.timePoints.length, 0)
      assert.match(r.notes[0].message, /时间.*待确认/u)
    })
  }

  it('shows only one citable notice when the entire cancellation is pasted multiple times', () => {
    const r = recognize('请于9月1日提交报告，现已取消。'.repeat(22))
    assert.equal(r.notes.length, 1)
    assert.equal(r.tasks.length, 0)
    assert.equal(r.evidence.length, 1)
  })
  it('keeps a replacement deadline after the old one is withdrawn', () => {
    const r = recognize('请在9月1日前提交报告，原定时间作废，改到9月3日。')
    assert.deepEqual(r.tasks.map(t => t.title), ['提交报告'])
    assert.deepEqual(r.timePoints.map(t => t.normalizedValue), ['2026-09-03'])
    assert.ok(r.ambiguities.some(a => a.field === '原截止时间' && a.message.includes('9月1日')))
  })

  it('never removes both independent actions for a bare ambiguous cancellation', () => {
    const r = recognize('请于9月1日前提交报告并上传问卷，现已取消。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['提交报告', false], ['上传问卷', false]])
    assert.ok(r.notes.some(n => n.message.includes('核对')))
  })

  it('retains the suggestion for a question about cancellation', () => {
    const r = recognize('9月1日9点参加说明会，现已取消？')
    assert.deepEqual(r.events.map(e => [e.title, e.selected]), [['参加说明会', false]])
    assert.ok(r.notes.some(n => n.message.includes('核对')))
  })
  it('retains the meeting when only its start time is invalidated', () => {
    const r = recognize('9月1日9点参加说明会，原定时间作废。')
    assert.deepEqual(r.events.map(e => [e.title, e.selected, e.startTimePointTempId]), [['参加说明会', false, null]])
    assert.equal(r.timePoints.length, 0)
  })
  for (const suffix of ['是否取消？', '取消了吗？', '说明会是否已取消？', '说明会已取消吗？']) {
    it('never decides a question on behalf of the student in ' + suffix, () => {
      const r = recognize('9月1日9点参加说明会，' + suffix)
      assert.deepEqual(r.events.map(event => event.selected), [false])
      assert.equal(r.timePoints.length, 1)
      assert.match(r.notes[0].message, /询问/)
    })
  }
  it('keeps the original booking for a question about a different object', () => {
    const r = recognize('9月1日9点参加说明会，签到是否已取消？')
    assert.deepEqual(r.events.map(event => event.selected), [true])
    assert.equal(r.notes.length, 0)
  })
  it('retires both ends of a withdrawn event interval', () => {
    const r = recognize('9月1日14:00至16:00参加交流会，原时间作废。')
    assert.deepEqual(r.events.map(event => [event.selected, event.startTimePointTempId, event.endTimePointTempId]), [[false, null, null]])
    assert.deepEqual(r.timePoints, [])
    assert.match(r.notes[0].message, /新时间待确认/)
  })
  it('limits a named cancellation to its matching action', () => {
    const r = recognize('请于9月1日前提交报告并上传问卷，现已取消上传问卷。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['提交报告', true]])
    assert.deepEqual(r.materials.map(m => m.name), ['报告'])
    assert.equal(r.timePoints.length, 1)
  })
  it('does not discard a confirmed task with the same title or deadline', () => {
    const existing: Task[] = [{
      id: 'existing', title: '提交报告', category: '课程', deadline: '2026-09-01', estimatedMinutes: 45,
      nextAction: '核对文件', description: '已确认的报告', priority: '中', priorityReason: '手动', status: '进行中',
      materials: [], dependencies: [], riskFlags: [], reminders: [], sourceIds: ['earlier'],
      history: [], createdAt: '2026-08-01T10:00:00+08:00', updatedAt: '2026-08-03T10:00:00+08:00',
    }]
    const saved = structuredClone(existing)
    Object.freeze(existing[0])
    Object.freeze(existing)
    const r = recognize('请在9月1日前提交报告，现已取消。', existing)
    assert.deepEqual(existing, saved)
    assert.deepEqual(r.tasks, [])
    assert.deepEqual(r.conflicts, [])
    assert.ok(r.notes[0].message.includes('已确认'))
  })

  it('does not drop the separate action or attach stale material to it', () => {
    const r = recognize('9月1日前提交报告，现已取消，另于9月5日前提交申请表。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['提交申请表', true]])
    assert.deepEqual(r.materials.map(m => m.name), ['申请表'])
    assert.deepEqual(r.timePoints.map(t => t.normalizedValue), ['2026-09-05'])
    assert.equal(r.notes.length, 1)
  })
})

describe('a qualification directly following the same deliverable', () => {
  for (const source of [
    '请交申请表，申请表可不交。',
    '请提交登记表, 登记表可以不提交。',
    '请于明天17点前提交课程报告，课程报告免交。',
    '请上传照片，照片不必上传。',
  ]) it('keeps an optional, unselected delivery with both clauses as evidence in ' + source, () => {
    const r = recognize(source)
    assert.deepEqual(r.tasks.map(t => [t.inferenceLevel, t.selected]), [['optional_suggestion', false]])
    assert.deepEqual(r.materials.map(m => [m.required, m.selected]), [[false, false]])
    assert.equal(r.notes.length, 0)
    const note = r.ambiguities.find(a => a.field === '提交要求')
    assert.ok(note && /可自行决定|可不交|免交/u.test(note.message))
    const ref = r.evidence.find(e => e.quote === source.slice(0, -1))
    assert.ok(ref && note.evidenceIds.includes(ref.id) && r.tasks[0].evidenceIds.includes(ref.id))
    assert.ok(r.materials[0].evidenceIds.includes(ref.id))
    if (source.includes('17点')) {
      assert.deepEqual(r.timePoints.map(t => [t.rawText, t.selected]), [['明天17点前', false]])
    }
  })

  for (const suffix of ['暂缓提交', '暂不交', '暂停提交']) {
    it('does not apply the original deadline during a pause in ' + suffix, () => {
      const source = '请于9月1日17点前提交登记表，登记表' + suffix
      const r = recognize(source)
      assert.deepEqual(r.tasks.map(t => [t.title, t.selected, t.timePointTempIds]), [['提交登记表', false, []]])
      assert.deepEqual(r.materials.map(m => [m.name, m.selected]), [['登记表', false]])
      assert.deepEqual(r.timePoints, [])
      assert.equal(r.notes.length, 0)
      const note = r.ambiguities.find(a => a.field === '提交要求')
      assert.ok(note && /暂缓.*核对/u.test(note.message))
      assert.ok(r.evidence.some(e => e.quote === source && note.evidenceIds.includes(e.id)))
    })
  }

  for (const suffix of ['可不交吗？', '是否免交。', '暂缓提交？', '不再提交吗？']) {
    it('leaves a question for review in ' + suffix, () => {
      const r = recognize('请于9月1日提交报告，报告' + suffix)
      assert.deepEqual(r.tasks.map(t => [t.title, t.selected, t.inferenceLevel]), [['提交报告', false, 'explicit']])
      assert.deepEqual(r.timePoints.map(t => [t.normalizedValue, t.selected]), [['2026-09-01', false]])
      assert.ok(r.ambiguities.some(a => a.field === '提交要求' && a.message.includes('询问')))
      assert.equal(r.notes.length, 0)
    })
  }

  for (const suffix of [
    '，个人报告免交', '，报告复印件免交', '，若已报名报告可不交', '，已交过的同学报告可不交',
    '，报告下周免交', '，报告可不交纸质版', '，报告暂不上传', '，报告免交证明',
    '。报告免交', '；报告免交', '，请留意通知，报告免交', '，\n报告免交',
  ]) it('keeps the original deadline when scope is not identical in ' + JSON.stringify(suffix), () => {
    const r = recognize('请于9月1日提交报告' + suffix + '。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['提交报告', true]])
    assert.deepEqual(r.timePoints.map(t => [t.normalizedValue, t.selected]), [['2026-09-01', true]])
    assert.ok(!r.ambiguities.some(a => a.field === '提交要求'))
  })

  for (const source of [
    '请打印申请表，申请表免交。',
    '请上传申请表，申请表不再交。',
    '请交申请表，申请表暂缓上传。',
    '请交申请表和报告，申请表和报告可不交。',
    '请提交申请表并上传问卷，问卷免交。',
  ]) it('never applies an exemption to another action or group in ' + source, () => {
    const r = recognize(source)
    assert.equal(r.tasks.length, source.includes('并') ? 2 : 1)
    assert.ok(r.tasks.every(t => t.selected))
    assert.ok(!r.ambiguities.some(a => a.field === '提交要求'))
  })

  it('keeps the existing condition when the original audience is restricted', () => {
    const r = recognize('如已报名，请交申请表，申请表可不交。')
    assert.deepEqual(r.tasks.map(t => [t.inferenceLevel, t.selected]), [['explicit', false]])
    assert.ok(r.ambiguities.some(a => a.field === '适用对象'))
    assert.ok(!r.ambiguities.some(a => a.field === '提交要求'))
  })

  it.each(['免交', '可不提交', '暂缓提交', '不再提交'])('材料名与状态之间可以有空格 %s', suffix => {
    const source = '请于明天17点前提交报告，报告  ' + suffix
    const r = recognize(source + '。')
    assert.ok(!r.tasks.some(t => t.selected))
    assert.ok(!r.materials.some(m => m.selected))
    assert.ok(!r.timePoints.some(p => p.selected))
    const note = r.ambiguities.find(a => a.field === (suffix === '不再提交' ? '取消说明' : '提交要求'))
    assert.ok(note && r.evidence.some(e => e.quote === source && note.evidenceIds.includes(e.id)))
  })

  it.each(['另附证明', '材料包括照片及证书', '另附身份证或学生证'])('新增材料依据不恢复豁免项的时间 %s', more => {
    const source = '请于明天17点前提交报告，报告免交'
    const r = recognize(source + '，' + more + '。')
    assert.equal(r.timePoints.length, 1)
    assert.equal(r.timePoints[0].selected, false)
    assert.ok(!r.ambiguities.some(a => a.field === '适用对象'))
    assert.ok(!r.materials.some(m => m.selected))
    assert.ok(r.tasks[0].description?.includes(more))
    const note = r.ambiguities.find(a => a.field === '提交要求')
    assert.ok(note && r.evidence.some(e => e.quote === source && note.evidenceIds.includes(e.id)))
  })

  it.each(['报告暂缓提交', '报告可以不交', '报告免交，另附证明', '报告可以不交吗？'])('仅待核的任务显示原文变更提示 %s', qualification => {
    const r = recognize('请于9月1日提交报告，' + qualification + '。请于9月2日上传问卷。')
    const [report, survey] = r.tasks
    const note = r.ambiguities.find(a => a.field === '提交要求')
    assert.ok(note && note.evidenceIds.some(id => report.evidenceIds.includes(id)))
    assert.ok(!note.evidenceIds.some(id => survey.evidenceIds.includes(id)))
    const warnings = (ids: string[]) => remainingWarnings(r, r.quality.reviewReasons, [], [ids])
    assert.equal(r.quality.needsHumanReview, true)
    assert.ok(warnings(report.evidenceIds).some(reason => reason.includes('提交要求')))
    assert.ok(!warnings(survey.evidenceIds).some(reason => reason.includes('提交要求')))
  })

  it('distinguishes an explicit withdrawal from an exemption', () => {
    const r = recognize('请于9月1日提交报告，报告不再提交。')
    assert.deepEqual([r.tasks, r.materials, r.timePoints], [[], [], []])
    assert.equal(r.notes.length, 1)
  })

  it('keeps a separate request after an exemption', () => {
    const r = recognize('请交申请表，申请表可不交，另于9月1日前上传照片。')
    assert.deepEqual(r.tasks.map(t => [t.title, t.selected]), [['交申请表', false], ['上传照片', true]])
    assert.deepEqual(r.materials.map(m => [m.name, m.selected]), [['申请表', false], ['照片', true]])
    assert.deepEqual(r.timePoints.map(t => [t.normalizedValue, t.selected]), [['2026-09-01', true]])
  })
})
