import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeRecognitionResult } from './recognition.mjs'
import { validateRecognitionQuality } from './recognition-quality.mjs'

const ref = '2027-02-01T10:00:00+08:00'
const evidence = (id, quotedText) => ({ id, quotedText })
const timePoint = (type, rawText, relatedTaskTempIds = ['t']) => ({
  tempId: 'p', type, rawText, normalizedValue: '2027-03-15T12:00:00+08:00',
  precision: 'exact', evidenceIds: ['e'], relatedTaskTempIds,
})
const task = (actionVerb, actionObject, title = actionVerb + actionObject) => ({
  tempId: 't', title, actionVerb, actionObject, inferenceLevel: 'explicit',
  evidenceIds: ['e'], timePointTempIds: ['p'], materialTempIds: [],
})
const run = (source, t, p, more = {}) => normalizeRecognitionResult({
  schemaVersion: '2.0', sourceSummary: { requiresAction: true }, projectMatch: { decision: 'standalone_task' },
  standaloneTasks: [t], evidence: [evidence('e', source)], timePoints: [p], ...more,
}, source, ref)
function checkLinks(result, source) {
  const ids = result.standaloneTasks.map(t => t.tempId)
  assert.equal(ids.length, 2)
  assert.equal(new Set(ids).size, 2)
  assert.deepEqual(result.timePoints[0].relatedTaskTempIds, ids)
  for (const t of result.standaloneTasks) {
    assert.equal(t.selected, false)
    assert.equal(t.inferenceLevel, 'strong_inference')
    assert.deepEqual(t.timePointTempIds, ['p'])
    assert.ok(t.evidenceIds.every(id => result.evidence.some(e => e.id === id && source.includes(e.quote))))
  }
  assert.ok(!validateRecognitionQuality(result, source).issues.some(i => i.code === 'INVALID_REFERENCE'))
  const again = normalizeRecognitionResult(result, source, ref)
  assert.deepEqual(again.standaloneTasks.map(t => t.tempId), ids)
}

const when = '3月15日12:00'
const event = { tempId: 'a', title: '进度例会', evidenceIds: ['e'], startTimePointTempId: 'p', inferenceLevel: 'explicit' }
test('two explicitly stated duties can share a single meeting, never an unrelated deadline', () => {
  const src = when + '召开进度例会，参会人须携带月报并说明整改情况。'
  const t = task('携带并说明', '月报、整改情况', '携带月报并说明整改情况')
  const p = timePoint('event_start', when)
  const result = run(src, t, p, { events: [event] })
  checkLinks(result, src)
  assert.deepEqual(result.standaloneTasks.map(t => t.title), ['携带月报', '说明整改情况'])
  for (const changes of [{ events: [] }, { events: [event, { ...event, tempId: 'b' }] },
    { timePoints: [{ ...p, type: 'task_deadline' }] }, { timePoints: [{ ...p, relatedTaskTempIds: [] }] },
    { conflicts: [{ id: 'revision' }] }]) {
    assert.equal(run(src, t, p, { events: [event], ...changes }).standaloneTasks.length, 1)
  }
  for (const prefix of ['自愿', '会前', '无需', '已经', '如果', '提前']) {
    assert.equal(run(src.replace('须', prefix), t, p, { events: [event] }).standaloneTasks.length, 1)
  }
})

test('an explicit creation and attachment keep the shared window and each has its own material', () => {
  const title = '绘制一幅海报并附版权声明'
  const src = title + '（提交时间：' + when + '前）。'
  const materials = ['海报', '版权声明'].map((name, i) => ({
    tempId: 'm' + i, name, evidenceIds: ['e'], relatedTaskTempIds: ['t'], required: true,
  }))
  const t = { ...task('绘制', title.slice(2)), materialTempIds: ['m0', 'm1'] }
  const p = timePoint('submission_deadline', when + '前')
  const result = run(src, t, p, { materials })
  checkLinks(result, src)
  assert.deepEqual(result.standaloneTasks.map(t => t.title), ['绘制一幅海报', '附版权声明'])
  result.standaloneTasks.forEach((t, i) => {
    assert.deepEqual(t.materialTempIds, [materials[i].tempId])
    assert.deepEqual(result.materials[i].relatedTaskTempIds, [t.tempId])
  })
  for (const changed of ['提交海报和版权声明', '绘制一幅海报并可选附版权声明', '无需' + title, '绘制一幅海报并附版权声明或来源说明']) {
    assert.equal(run(src.replace(title, changed), { ...t, title: changed }, p, { materials }).standaloneTasks.length, 1)
  }
  assert.equal(run(src, t, p, { materials: [materials[0], { ...materials[1], required: false }] }).standaloneTasks.length, 1)
})

test('a trailing eligibility sentence applies to the whole schedule and stays reviewable', () => {
  const first = when + '召开进度例会'
  const second = '携带项目记录'
  const src = first + '；' + second + '。仅已报名的成员参加。'
  const result = run(src, { ...task('携带', '项目记录'), evidenceIds: ['b'] }, timePoint('event_start', when),
    { events: [event], evidence: [evidence('e', first), evidence('b', second)] })
  assert.equal(result.standaloneTasks[0].selected, false)
  assert.equal(result.events[0].selected, false)
  assert.ok(result.ambiguities.some(a => a.field === '适用对象'
    && a.evidenceIds.some(id => result.evidence.find(e => e.id === id)?.quote === '仅已报名的成员参加')))
})

test('a separate participation statement must directly refer to the scheduled activity', () => {
  const first = '进度例会定于' + when + '举行'
  const choice = '本次活动自愿报名'
  const t = { ...task('报名', event.title), timePointTempIds: [], evidenceIds: ['opt'] }
  const check = (middle, after = '') => run(first + middle + choice + '。' + after, t, timePoint('event_start', when, []),
    { events: [event], evidence: [evidence('e', first), evidence('opt', choice)] })
  const result = check('，')
  assert.equal(result.events[0].selected, false)
  assert.equal(result.standaloneTasks.length, 0)
  assert.deepEqual(result.evidence.map(e => e.quote), [first, choice])
  for (const other of [check('。另有读书会，'), check('，', '请扫码填写申请表。'), check('，', '名额有限。')]) {
    assert.equal(other.standaloneTasks.length, 1)
    assert.equal(other.standaloneTasks[0].selected, false)
  }
})
