import assert from 'node:assert/strict'
import test from 'node:test'
import { alignAttendance } from './attendance.mjs'
import { normalizeRecognitionResult } from './recognition.mjs'

function fixture(name = '校园音乐交流会', suffix = '') {
  const rawText = '3月4日14:30'
  const title = '参加' + name + suffix
  const quote = rawText + '在艺术楼B102' + title
  const task = { tempId: 'duty', title, description: title, actionVerb: '参加', actionObject: name,
    hierarchyType: 'task', parentTempId: null, dependencyTempIds: [], completionCriteria: [], materialTempIds: [],
    timePointTempIds: ['start'], evidenceIds: ['q'], selected: true, inferenceLevel: 'explicit', confidence: 0.9 }
  const start = { tempId: 'start', rawText, type: 'event_start', normalizedValue: '2027-03-04T14:30:00+08:00',
    precision: 'exact', needsConfirmation: false, relatedTaskTempIds: ['duty'], relatedMaterialTempIds: [],
    evidenceIds: ['q'], confidence: 0.95 }
  return { tasks: [task], events: [], points: [start], materials: [], source: quote + '。',
    evidence: new Map([['q', { id: 'q', quote, confidence: 0.85 }]]) }
}

function unchanged(data) {
  const original = structuredClone(data)
  alignAttendance(data)
  assert.deepEqual(data, original)
}

test('pure attendance gets one unselected event with the cited start and location', () => {
  const data = fixture()
  const tasks = structuredClone(data.tasks)
  alignAttendance(data)
  assert.deepEqual(data.tasks, tasks)
  assert.equal(data.events.length, 1)
  assert.deepEqual(data.events[0], { tempId: 'event-attendance-1', title: '校园音乐交流会',
    description: data.evidence.get('q').quote, location: '艺术楼B102', startTimePointTempId: 'start',
    endTimePointTempId: null, evidenceIds: ['q'], selected: false, inferenceLevel: 'strong_inference',
    confidence: 0.7 })
  unchanged(data)
})

test('preserves the separate check-in and original task references for a gathering', () => {
  for (const ending of ['并签到', '，完成签到', '并完成签到']) {
    const data = fixture('出发前集合', ending)
    if (ending === '并签到') data.tasks[0].actionVerb = '参加并签到'
    alignAttendance(data)
    assert.equal(data.events[0].title, '出发前集合')
    assert.equal(data.events[0].selected, false)
    const [task] = data.tasks
    assert.equal(task.tempId, 'duty')
    assert.equal(task.actionVerb, '完成')
    assert.equal(task.actionObject, '出发前集合签到')
    assert.equal(task.selected, false)
    assert.equal(task.userConfirmationRequired, true)
    assert.deepEqual(task.timePointTempIds, ['start'])
    assert.deepEqual(data.points[0].relatedTaskTempIds, ['duty'])
    assert.deepEqual(task.evidenceIds, ['q'])
    unchanged(data)
  }
})

test('a later appointment retains its own place, date and distinct ID', () => {
  const data = fixture()
  data.source = '9:20在创意园参加开幕式，' + data.source
  data.events.push({ tempId: 'event-attendance-1', title: '开幕式', evidenceIds: ['prior'] })
  alignAttendance(data)
  assert.equal(data.events[1].tempId, 'event-attendance-2')
  assert.equal(data.events[1].location, '艺术楼B102')
  assert.equal(data.events[1].startTimePointTempId, 'start')
})

test('declines weak evidence, negatives, replies and compound duties including truncated quotes', () => {
  for (const prefix of ['不必', '如果', '是否', '自愿', '可以', '暂定', '请回复是否', '取消', '暂缓', '请携带证件，', '请先签到，']) {
    const data = fixture()
    data.source = prefix + data.source
    unchanged(data)
  }
  for (const suffix of ['并发言', '签到', '并出示证件', '后再领取材料', '或参加其他会议', '之前申请']) {
    unchanged(fixture('校园音乐交流会', suffix))
    const data = fixture()
    data.source = data.evidence.get('q').quote + suffix
    unchanged(data)
  }
  unchanged(fixture('实践安排'))
  unchanged(fixture('报名校友见面会'))
  unchanged(fixture('校友见面会', '并签到'))
  for (const mutate of [
    d => { d.source += d.source },
    d => { d.source = d.source.replace('交流会', '见面会') },
    d => { d.evidence.clear() },
    d => { d.tasks[0].description += '并负责拍摄' },
    d => { d.tasks[0].actionObject = '音乐交流会' },
    d => { d.tasks[0].actionVerb = '确认' },
    d => { d.tasks[0].title += '并领取材料' },
    d => { d.tasks[0].inferenceLevel = 'optional_suggestion' },
  ]) {
    const data = fixture()
    mutate(data)
    unchanged(data)
  }
})

test('normalizer removes only the arrival task and retains the linked check-in on a second pass', () => {
  const first = fixture('行前集合', '并签到')
  const next = fixture()
  const nextLine = '16:00再到图书馆参加校园音乐交流会'
  const raw = {
    schemaVersion: '2.0', sourceSummary: { requiresAction: true },
    standaloneTasks: [first.tasks[0], { ...next.tasks[0], tempId: 'talk',
      title: '到图书馆参加校园音乐交流会', evidenceIds: ['next'], timePointTempIds: ['later'] }],
    timePoints: [first.points[0], { ...next.points[0], tempId: 'later', rawText: '16:00',
      normalizedValue: '2027-03-04T16:00:00+08:00', relatedTaskTempIds: ['talk'], evidenceIds: ['next'] }],
    evidence: [{ id: 'q', quotedText: first.evidence.get('q').quote }, { id: 'next', quotedText: nextLine }],
  }
  const line = first.evidence.get('q').quote + '，' + nextLine + '。'
  const normalize = data => normalizeRecognitionResult(data, line, '2027-03-01T10:00:00+08:00')
  const once = normalize(raw)
  for (const result of [once, normalize(once)]) {
    assert.deepEqual(result.standaloneTasks.map(t => [t.tempId, t.title, t.selected]), [['duty', '完成行前集合签到', false]])
    assert.deepEqual(result.timePoints.map(t => t.relatedTaskTempIds), [['duty'], []])
    assert.deepEqual(result.events.map(e => [e.title, e.location, e.startTimePointTempId, e.selected]),
      [['行前集合', '艺术楼B102', 'start', false], ['校园音乐交流会', '图书馆', 'later', false]])
  }
  const conflict = normalize({ ...raw, conflicts: [{ id: 'conflict-date', type: 'deadline', message: '活动时间待定' }] })
  assert.equal(conflict.events.some(e => e.title === '校园音乐交流会'), false)
  assert.equal(conflict.standaloneTasks.some(t => t.tempId === 'talk'), true)
})

test('does not repurpose ambiguous starts, other task references or incoming dependencies', () => {
  for (const mutate of [
    d => { d.points[0].type = 'task_deadline' },
    d => { d.points[0].needsConfirmation = true },
    d => { d.points[0].precision = 'relative' },
    d => { d.points[0].evidenceIds = ['other'] },
    d => { d.points[0].relatedTaskTempIds = [] },
    d => { d.points[0].relatedTaskTempIds.push('second') },
    d => { d.points.push({ ...d.points[0], tempId: 'second' }) },
    d => { d.tasks[0].timePointTempIds = [] },
    d => { d.tasks[0].timePointTempIds.push('later') },
    d => { d.tasks[0].materialTempIds.push('badge') },
    d => { d.tasks[0].completionCriteria.push('拿到回单') },
    d => { d.tasks[0].dependencyTempIds.push('prepare') },
    d => { d.tasks[0].parentTempId = 'parent' },
    d => { d.tasks.push({ tempId: 'child', dependencyTempIds: ['duty'], hierarchyType: 'subtask' }) },
    d => { d.materials.push({ tempId: 'document', relatedTaskTempIds: ['duty'] }) },
    d => { d.events.push({ title: '其他事项', startTimePointTempId: 'start', evidenceIds: [] }) },
  ]) {
    const data = fixture()
    mutate(data)
    unchanged(data)
  }
})
