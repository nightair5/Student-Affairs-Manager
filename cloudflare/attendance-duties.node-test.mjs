import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeRecognitionResult } from './recognition.mjs'
import { validateRecognitionQuality } from './recognition-quality.mjs'

function fixture(separate = false) {
  const source = '请于3月4日14:30参加摄影讲座' + (separate ? '，3月5日16:00前' : '并') + '提交作品清单。'
  const actionVerb = separate ? '提交' : '参加'
  const actionObject = separate ? '作品清单' : '摄影讲座并提交作品清单'
  const task = { tempId: 'work', title: actionVerb + actionObject, actionVerb, actionObject, evidenceIds: ['quote'],
    timePointTempIds: ['start'], materialTempIds: ['list'], selected: true, inferenceLevel: 'explicit' }
  const start = { tempId: 'start', type: 'event_start', rawText: '3月4日14:30', precision: 'exact',
    normalizedValue: '2027-03-04T14:30:00+08:00', relatedTaskTempIds: ['work'], evidenceIds: ['quote'] }
  const due = { tempId: 'due', type: 'submission_deadline', rawText: '3月5日16:00前', precision: 'exact',
    normalizedValue: '2027-03-05T16:00:00+08:00', relatedTaskTempIds: [], evidenceIds: ['quote'] }
  const raw = {
    schemaVersion: '2.0', sourceSummary: { requiresAction: true, notificationType: 'event_notice' },
    projectMatch: { decision: 'standalone_task' }, evidence: [{ id: 'quote', quotedText: source }],
    standaloneTasks: [task], timePoints: separate ? [start, due] : [start],
    events: [{ tempId: 'talk', title: '摄影讲座', startTimePointTempId: 'start', evidenceIds: ['quote'] }],
    materials: [{ tempId: 'list', name: '作品清单', relatedTaskTempIds: ['work'], evidenceIds: ['quote'] }],
  }
  return { raw, source, task, start, due }
}

const normalize = ({ raw, source, timezone }) => normalizeRecognitionResult(raw, source, '2027-01-15T00:00:00Z', timezone)

test('keeps a cited delivery embedded in an attendance task with the same identity and no invented deadline', () => {
  for (const project of [false, true]) {
    const data = fixture()
    if (project) {
      data.raw.milestones = [{ tempId: 'phase', title: '现场交流', tasks: data.raw.standaloneTasks, evidenceIds: ['quote'] }]
      data.raw.standaloneTasks = []
      data.raw.projectMatch.decision = 'new_project'
    }
    const result = normalize(data)
    const tasks = project ? result.milestones[0].tasks : result.standaloneTasks
    assert.equal(tasks.length, 1)
    assert.deepEqual([tasks[0].tempId, tasks[0].title, tasks[0].actionVerb, tasks[0].actionObject],
      ['work', '提交作品清单', '提交', '作品清单'])
    assert.deepEqual(tasks[0].materialTempIds, ['list'])
    assert.deepEqual(result.materials[0].relatedTaskTempIds, ['work'])
    assert.equal(result.materials[0].selected, false)
    assert.equal(tasks[0].selected, false)
    assert.equal(tasks[0].inferenceLevel, 'strong_inference')
    assert.equal(result.events[0].startTimePointTempId, 'start')
    assert.deepEqual(result.timePoints.map(p => p.type), ['event_start'])
    assert.equal(result.evidence[0].quote, data.source)
    assert.equal(validateRecognitionQuality(result, data.source).issues.some(i => i.severity === 'error' || i.code === 'MISSING_ACTION'), false)
    assert.deepEqual(normalize({ ...data, raw: result }), result)
  }
})

test('an on-site handoff retains its start and does not invent a material', () => {
  const data = fixture()
  data.source = '请于3月4日14:30出席环保培训并现场上交反馈表。'
  data.raw.evidence[0].quotedText = data.source
  data.raw.events[0].title = '环保培训'
  data.raw.materials = []
  Object.assign(data.task, { actionVerb: '出席', actionObject: '环保培训并现场上交反馈表', title: '出席环保培训', materialTempIds: [] })
  const result = normalize(data)
  assert.equal(result.standaloneTasks[0].title, '上交反馈表')
  assert.deepEqual(result.standaloneTasks[0].timePointTempIds, ['start'])
  assert.deepEqual(result.timePoints[0].relatedTaskTempIds, ['work'])
  assert.deepEqual(result.materials, [])
})

test('never invents or duplicates a delivery from a condition, another audience or an incomplete excerpt', () => {
  for (const prefix of ['不必', '自愿', '有兴趣的同学', '请老师代为', '若决定', '是否']) {
    const data = fixture()
    data.source = prefix + data.source
    assert.equal(normalize(data).standaloneTasks.length, 0)
  }
  const partial = fixture()
  partial.raw.evidence[0].quotedText = '参加摄影讲座'
  assert.equal(normalize(partial).standaloneTasks.length, 0)
  const existing = fixture()
  existing.raw.standaloneTasks.push({ ...existing.task, tempId: 'other', title: '提交作品清单', actionVerb: '提交', actionObject: '作品清单' })
  assert.deepEqual(normalize(existing).standaloneTasks.map(t => t.tempId), ['other'])
})

test('moves both edges to a distinct quoted deadline, leaving the event on its original start', () => {
  const data = fixture(true)
  const result = normalize(data)
  const [start, due] = result.timePoints
  assert.deepEqual(start.relatedTaskTempIds, [])
  assert.deepEqual(due.relatedTaskTempIds, ['work'])
  assert.deepEqual(result.standaloneTasks[0].timePointTempIds, ['due'])
  assert.equal(result.standaloneTasks[0].selected, false)
  assert.equal(due.selected, false)
  assert.equal(start.selected, true)
  assert.equal(result.events[0].startTimePointTempId, 'start')
  assert.deepEqual(result.timePoints.map(p => p.normalizedValue), [data.start.normalizedValue, data.due.normalizedValue])
  assert.deepEqual(normalize({ ...data, raw: result }), result)
})

test('supports separate citations for attendance and delivery without combining or overwriting excerpts', () => {
  const data = fixture(true)
  const [arrival, handoff] = data.source.split('，')
  data.raw.evidence = [{ id: 'quote', quotedText: arrival }, { id: 'handoff', quotedText: handoff }]
  data.task.evidenceIds = data.due.evidenceIds = data.raw.materials[0].evidenceIds = ['handoff']
  data.due.rawText = '3月5日16:00'
  const result = normalize(data)
  assert.deepEqual(result.standaloneTasks[0].timePointTempIds, ['due'])
  assert.deepEqual(result.standaloneTasks[0].evidenceIds, ['handoff'])
  assert.deepEqual(result.timePoints[0].evidenceIds, ['quote'])
  assert.deepEqual(result.evidence.map(e => e.quote), [arrival, handoff])
})

test('does not move times across actors, on-site handoffs, doubtful dates or occupied deadlines', () => {
  for (const change of [
    d => { d.source = d.source.replace('，', '，老师于') },
    d => { d.source = d.source.replace('，', '并现场提交作品清单，') },
    d => { d.source = d.source.replace('前提交', '前无需提交') },
    d => { d.source += '后续日期可能变更。' },
    d => { d.due.normalizedValue = '2027-03-06T16:00:00+08:00' },
    d => { d.start.normalizedValue = '2027-03-04T15:30:00+08:00' },
    d => { d.start.rawText += '前' },
    d => { d.timezone = 'Europe/Paris' },
    d => { d.due.evidenceIds = [] },
    d => { d.due.needsConfirmation = true },
    d => { d.due.relatedTaskTempIds = ['other'] },
    d => { d.raw.timePoints.push({ ...d.due, tempId: 'second' }) },
    d => { d.raw.conflicts = [{ id: 'conflict-date', type: 'deadline', message: '日期待核对' }] },
  ]) {
    const data = fixture(true)
    change(data)
    data.raw.evidence[0].quotedText = data.source
    const result = normalize(data)
    assert.deepEqual(result.standaloneTasks[0].timePointTempIds, ['start'])
    assert.deepEqual(result.timePoints[0].relatedTaskTempIds, ['work'])
    assert.ok(!result.timePoints[1].relatedTaskTempIds.includes('work'))
  }
})

// Gathering and check-in are often delivered as two adjacent quotations.
function listedGathering(lead = '请于', change = () => {}) {
  const clock = '4月9日9:05'
  const gather = lead + clock + '在校史馆北门集合'
  const check = '并完成签到'
  const source = gather + check + '，随后前往报告厅。'
  const raw = {
    schemaVersion: '2.0', sourceSummary: { requiresAction: true }, projectMatch: { decision: 'standalone_task' },
    evidence: [{ id: 'venue', quotedText: gather }, { id: 'check', quotedText: check }],
    standaloneTasks: [
      { tempId: 'a', title: clock + '在校史馆北门集合', actionVerb: '集合', actionObject: '校史馆北门',
        evidenceIds: ['venue'], timePointTempIds: ['p'], inferenceLevel: 'explicit' },
      { tempId: 'b', title: '完成签到', actionVerb: '完成', actionObject: '签到', dependencyTempIds: ['a'],
        evidenceIds: ['check'], timePointTempIds: ['p'], inferenceLevel: 'explicit' },
    ],
    timePoints: [{ tempId: 'p', rawText: clock, normalizedValue: '2027-04-09T09:05:00+08:00',
      type: 'task_deadline', precision: 'exact', evidenceIds: ['venue'], relatedTaskTempIds: ['a', 'b'] }],
  }
  change(raw)
  return { raw, source }
}

test('two consecutive citations support an arrival event and a separate check-in, without a phantom deadline', () => {
  const { raw, source } = listedGathering()
  const result = normalize({ raw, source })
  for (const x of [result, normalize({ raw: result, source })]) {
    assert.deepEqual(x.events.map(e => [e.title, e.location, e.selected]), [['集合', '校史馆北门', false]])
    assert.equal(x.events[0].startTimePointTempId, 'p')
    assert.deepEqual(x.standaloneTasks.map(t => t.tempId), ['b'])
    const duty = x.standaloneTasks[0]
    assert.equal(duty.selected, false)
    assert.deepEqual(duty.dependencyTempIds, [])
    assert.deepEqual(duty.evidenceIds.sort(), ['check', 'venue'])
    assert.deepEqual(duty.timePointTempIds, ['p'])
    assert.equal(x.timePoints[0].type, 'event_start')
    assert.equal(x.timePoints[0].selected, false)
    assert.deepEqual(x.timePoints[0].relatedTaskTempIds, ['b'])
    assert.ok(!validateRecognitionQuality(x, source).issues.some(i => i.code === 'INVALID_REFERENCE'))
  }
})

test('no arrival conversion for a conditional message, another assignee, a different clock or a third obligation', () => {
  for (const fixture of [
    { ...listedGathering(), source: '若能参加，' + listedGathering().source },
    listedGathering('如能参加，请于'), listedGathering('请通知其余成员于'), listedGathering('取消原定'),
    listedGathering('请于', r => { r.timePoints[0].normalizedValue = '2027-04-09T10:05:00+08:00' }),
    listedGathering('请于', r => { r.standaloneTasks[0].completionCriteria = ['清点人数'] }),
    listedGathering('请于', r => { r.standaloneTasks.push({ ...r.standaloneTasks[1], tempId: 'c', title: '领取证件', actionVerb: '领取', actionObject: '证件' }) }),
  ]) {
    const x = normalize(fixture)
    assert.equal(x.events.length, 0)
    assert.equal(x.timePoints[0].type, 'task_deadline')
    assert.ok(x.standaloneTasks.some(t => t.tempId === 'a'))
  }
})

test('redundant attendance does not delay correction of the hand-in until a second pass', () => {
  const d = fixture(true)
  d.raw.standaloneTasks.push({ tempId: 'go', title: '参加摄影讲座', actionVerb: '参加', actionObject: '摄影讲座',
    timePointTempIds: ['start'], evidenceIds: ['quote'] })
  d.start.relatedTaskTempIds.push('go')
  const first = normalize(d)
  assert.deepEqual(first.standaloneTasks.map(t => t.timePointTempIds), [['due']])
  assert.equal(first.standaloneTasks[0].selected, false)
  assert.deepEqual(first, normalize({ ...d, raw: first }))
})

test('an unresolved owner does not silently free a deadline for a different duty', () => {
  const d = fixture(true)
  d.due.relatedTaskTempIds.push('unknown')
  const first = normalize(d)
  assert.deepEqual(first.standaloneTasks[0].timePointTempIds, ['start'])
  assert.equal(first.timePoints[1].needsConfirmation, true)
  assert.equal(first.standaloneTasks[0].selected, false)
  assert.deepEqual(first, normalize({ ...d, raw: first }))
})
