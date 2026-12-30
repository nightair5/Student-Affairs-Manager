import assert from 'node:assert/strict'
import test from 'node:test'
import { alignAttendance, guardMeetingDetails } from './attendance.mjs'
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

function venue(line, location = null) {
  return {
    events: [{ tempId: 'session', title: '模拟课堂', description: '周五模拟课堂，地点为' + location,
      evidenceIds: ['session-ref'], selected: true, location }],
    ambiguities: [{ id: 'clock', field: '授课时间', message: '周五几点开始？', evidenceIds: ['session-ref'] }],
    points: [], tasks: [], source: line, evidence: new Map([['session-ref', { id: 'session-ref', quote: line }]]),
  }
}

function unchangedMeeting(data) {
  const original = structuredClone(data)
  guardMeetingDetails(data)
  assert.deepEqual(data, original)
}

test('a deferred venue gets its own question with the exact source even if the start is uncertain', () => {
  const direct = venue('模拟课堂地点另行通知。')
  guardMeetingDetails(direct)
  assert.equal(direct.ambiguities[1].field, '活动地点')
  for (const phrase of ['地点另行通知', '具体地点后续通知', '教室待定', '教室后面说']) {
    const data = venue('周五上午模拟课堂，' + phrase + '。', phrase === '教室后面说' ? '教室后面' : null)
    const refs = structuredClone(data.evidence)
    guardMeetingDetails(data)
    assert.equal(data.ambiguities.length, 2)
    assert.equal(data.ambiguities[1].field, '活动地点')
    assert.ok(data.ambiguities[1].message.includes(phrase))
    assert.deepEqual(data.ambiguities[1].evidenceIds, ['session-ref'])
    assert.equal(data.events[0].location, null)
    assert.equal(data.events[0].selected, false)
    assert.deepEqual(data.evidence, refs)
    assert.equal(data.points.length, 0)
    if (phrase === '教室后面说') assert.equal(data.events[0].description.includes('地点为'), false)
    unchangedMeeting(data)
  }
})

test('does not erase physical places or assign a different event’s venue', () => {
  unchangedMeeting(venue('模拟课堂在教室后面集合。', '教室后面'))
  unchangedMeeting(venue('模拟课堂在教室后面说普通话。', '教室后面'))
  unchangedMeeting(venue('模拟课堂在教室后面说。', '教室后面'))
  unchangedMeeting(venue('模拟课堂地点另行通知。后定在教学楼。', '教学楼'))
  unchangedMeeting(venue('模拟课堂，教室另行通知。改为线上。', '线上'))
  unchangedMeeting(venue('模拟课堂。另有体育活动，地点另行通知。'))
  const two = venue('模拟课堂，教室另行通知。')
  two.events.push({ tempId: 'another', title: '其他活动' })
  unchangedMeeting(two)
  const missing = venue('模拟课堂，教室另行通知。')
  missing.evidence.get('session-ref').quote = '模拟课堂'
  unchangedMeeting(missing)
})

function review() {
  const snippets = ['请先准备研究计划', '专家组近日将核查', '具体日期另行通知']
  const evidence = new Map(snippets.map((quote, i) => ['q' + i, { id: 'q' + i, quote }]))
  const common = { normalizedValue: null, needsConfirmation: true, precision: 'vague', selected: false }
  return {
    tasks: [{ tempId: 'outline', actionVerb: '准备', timePointTempIds: ['soon', 'personal'],
      evidenceIds: ['q0'], materialTempIds: ['paper'], selected: true }],
    events: [{ tempId: 'review', title: '专家组核查', startTimePointTempId: 'later', selected: true, evidenceIds: ['q1', 'q2'] }],
    points: [
      { ...common, tempId: 'soon', rawText: '近日', type: 'task_deadline', relatedTaskTempIds: ['outline'],
        relatedMaterialTempIds: ['paper'], evidenceIds: ['q1'] },
      { ...common, tempId: 'later', rawText: snippets[2], type: 'event_start', relatedTaskTempIds: [],
        relatedMaterialTempIds: [], evidenceIds: ['q2'] },
      { tempId: 'personal', rawText: '周一前', type: 'task_deadline', relatedTaskTempIds: ['outline'], selected: true },
    ],
    ambiguities: [{ id: 'review-date', field: '核查日期', evidenceIds: ['q2'] }],
    source: snippets.join('，') + '。另请周一前备好提纲。', evidence,
  }
}

test('one host review retains both citations and leaves a separate personal deadline intact', () => {
  const data = review()
  const { evidence, ambiguities, points } = structuredClone(data)
  guardMeetingDetails(data)
  assert.deepEqual(data.evidence, evidence)
  assert.deepEqual(data.ambiguities, ambiguities)
  assert.equal(data.points.length, 2)
  assert.deepEqual(data.points[1], points[2])
  assert.deepEqual(data.points[0].evidenceIds, ['q1', 'q2'])
  assert.equal(data.points[0].type, 'event_start')
  assert.equal(data.points[0].normalizedValue, null)
  assert.equal(data.points[0].selected, false)
  assert.deepEqual(data.points[0].relatedTaskTempIds, [])
  assert.deepEqual(data.points[0].relatedMaterialTempIds, [])
  assert.equal(data.events[0].startTimePointTempId, 'soon')
  assert.equal(data.events[0].selected, false)
  assert.deepEqual(data.tasks[0].timePointTempIds, ['personal'])
  assert.equal(data.tasks[0].selected, false)
  unchangedMeeting(data)
})

test('preserves independent dates and ambiguous actors without reclassifying tasks', () => {
  for (const change of [
    d => { d.source += '另有核查安排。' },
    d => { d.source = d.source.replace('专家组近日将核查', '学生近日将核查') },
    d => { d.source = d.source.replace('核查，', '核查前完成，') },
    d => { d.events[0].title = '校方审核' },
    d => { d.events = [] },
    d => { d.events[0].startTimePointTempId = 'personal' },
    d => { d.tasks[0].actionVerb = '提交' },
    d => { d.points[0].precision = 'exact' },
    d => { d.points[0].normalizedValue = '2027-06-30' },
    d => { d.points[0].evidenceIds = ['q0'] },
    d => { d.points[0].relatedMaterialTempIds = ['unknown'] },
    d => { d.points[1].type = 'task_deadline' },
    d => { d.points[1].rawText = '其他日期' },
  ]) {
    const data = review()
    change(data)
    unchangedMeeting(data)
  }
})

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
