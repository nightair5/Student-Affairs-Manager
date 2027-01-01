import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeRecognitionResult } from './recognition.mjs'

const now = '2027-04-03T11:12:00+08:00'
const point = (id, rawText, iso) => ({
  type: 'task_deadline', tempId: id, rawText, normalizedValue: iso, timezone: 'Asia/Shanghai',
  precision: iso ? 'exact' : 'vague', needsConfirmation: !iso, selected: Boolean(iso),
  evidenceIds: [id], relatedTaskTempIds: [], relatedMaterialTempIds: [],
})
const normalize = (source, values) => normalizeRecognitionResult({
  schemaVersion: '2.0', sourceSummary: { requiresAction: true }, ...values,
}, source, now)

function schedule() {
  const timePoints = [
    point('a', '7月3日9:00', '2027-07-03T09:00:00+08:00'),
    point('b', '当日11:20前', '2027-04-03T11:20:00+08:00'),
    point('c', '同日16:30前', '2027-07-03T06:30:00+08:00'),
  ]
  const quotes = ['7月3日9:00取件', '当日11:20前复核', '同日16:30前上传附件']
  const evidence = quotes.map((quotedText, i) => ({ id: timePoints[i].tempId, quotedText }))
  return { source: quotes.join('；'), timePoints, evidence }
}

test('later explicit same-day clocks keep their individual times and cite the dated instruction', () => {
  const input = schedule()
  const result = normalize(input.source, input)
  assert.deepEqual(result.timePoints.map(t => t.normalizedValue), [
    '2027-07-03T09:00:00+08:00', '2027-07-03T11:20:00+08:00', '2027-07-03T16:30:00+08:00',
  ])
  assert.deepEqual(result.timePoints.map(t => t.evidenceIds), [['a'], ['b', 'a'], ['c', 'a']])
  assert.ok(result.timePoints.every(t => t.selected && !t.needsConfirmation))
  assert.deepEqual(normalize(input.source, result).timePoints, result.timePoints)
})

test('do not inherit a competing, vague, uncited or differently zoned date', () => {
  for (const edit of [
    x => { x.source += '；7月4日改签' },
    x => { x.source = '暂定' + x.source },
    x => { x.source = '当地时间' + x.source },
    x => { x.source = x.source.replace('；', '。\n') },
    x => { x.timePoints[0].needsConfirmation = true },
    x => { x.timePoints[0].evidenceIds = [] },
    x => { x.timePoints[0].timezone = 'Asia/Tokyo' },
  ]) {
    const input = schedule()
    edit(input)
    const result = normalize(input.source, input)
    assert.equal(result.timePoints[1].normalizedValue, input.timePoints[1].normalizedValue)
  }
})

test('a day without month cannot keep an unrelated date borrowed from the reference time', () => {
  const clock = point('a', '10:20', '2027-04-03T10:20:00+08:00')
  const quotedText = '9号10:20交资料'
  const result = normalize(quotedText, { evidence: [{ id: 'a', quotedText }], timePoints: [clock] })
  assert.equal(result.timePoints[0].normalizedValue, null)
  assert.ok(result.timePoints[0].needsConfirmation && !result.timePoints[0].selected)
})

test('two fully written deadlines keep the clocks of their own evidence even if the dates are reversed', () => {
  const a = '2027年7月12日16:00前'
  const b = '2027年7月10日11:15前'
  const first = '2027-07-12T16:00:00+08:00'
  const second = '2027-07-10T11:15:00+08:00'
  const input = {
    evidence: [{ id: 'a', quotedText: a + '交终稿' }, { id: 'b', quotedText: b + '交初稿' }],
    timePoints: [point('a', a, second), point('b', b, first)],
  }
  const source = input.evidence.map(e => e.quotedText).join('，')
  assert.deepEqual(normalize(source, input).timePoints.map(t => t.normalizedValue), [first, second])
  assert.deepEqual(normalize('暂定' + source, input).timePoints.map(t => t.normalizedValue), [second, first])
})

test('a venue announcement with a pending location is not an extra event start', () => {
  const quotedText = '场地另行公布'
  const input = {
    timePoints: [{ ...point('p', '另行公布', null), type: 'event_start' }],
    evidence: [{ id: 'p', quotedText }],
    ambiguities: [{ id: 'where', field: '地点', message: '场地在哪里？', options: [], evidenceIds: ['p'] }],
  }
  const result = normalize(quotedText, input)
  assert.deepEqual(result.timePoints, [])
  assert.equal(result.ambiguities.length, 1)
  assert.equal(result.evidence[0].quote, quotedText)
  assert.equal(normalize('时间和' + quotedText, input).timePoints.length, 1)
  input.evidence[0].quotedText = '场地和时间另行公布'
  assert.equal(normalize(input.evidence[0].quotedText, input).timePoints.length, 1)
})

test('an instruction to start preparing now does not require inventing a deadline', () => {
  const quotedText = '现在先把申请材料准备好'
  const input = {
    standaloneTasks: [{ tempId: 'task', title: '准备申请材料', actionVerb: '准备', actionObject: '申请材料',
      inferenceLevel: 'explicit', evidenceIds: ['p'], timePointTempIds: ['p'] }],
    timePoints: [{ ...point('p', quotedText, null), relatedTaskTempIds: ['task'] }],
    evidence: [{ id: 'p', quotedText }],
    ambiguities: [{ id: 'when', field: '准备截止时间', message: quotedText + '，未写明何时截止。', evidenceIds: ['p'] }],
  }
  const result = normalize(quotedText, input)
  assert.equal(result.timePoints.length, 0)
  assert.equal(result.ambiguities.length, 0)
  assert.deepEqual(result.standaloneTasks[0].timePointTempIds, [])
  assert.ok(result.standaloneTasks[0].selected)
  const constrained = normalize(quotedText + '，具体截止另行通知', input)
  assert.equal(constrained.timePoints.length, 1)
  assert.equal(constrained.ambiguities.length, 1)
})
