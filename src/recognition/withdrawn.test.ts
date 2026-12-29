import { assert, describe, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import type { Task } from '../types'
import { isRecognitionResult } from './schema'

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
