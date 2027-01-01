import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeRecognitionResult } from './recognition.mjs'
import { validateRecognitionQuality } from './recognition-quality.mjs'

const normalize = (raw, source) => normalizeRecognitionResult(raw, source, '2027-02-01T10:00:00+08:00')
const when = '3月15日14:30'
function fixture(source, verb, object, names) {
  return {
    schemaVersion: '2.0',
    sourceSummary: { requiresAction: true }, projectMatch: { decision: 'standalone_task' },
    evidence: [{ id: 'ref', quotedText: source }],
    standaloneTasks: [{
      tempId: 'work', title: verb + object, actionVerb: verb, actionObject: object, inferenceLevel: 'explicit',
      evidenceIds: ['ref'], timePointTempIds: ['point'], materialTempIds: names.map((_, i) => 'm' + i),
    }],
    materials: names.map((name, i) => ({ tempId: 'm' + i, name, required: true,
      relatedTaskTempIds: ['work'], evidenceIds: ['ref'] })),
    timePoints: [{
      tempId: 'point', type: 'submission_deadline', rawText: when + '前', normalizedValue: '2027-03-15T14:30:00+08:00',
      precision: 'exact', evidenceIds: ['ref'], relatedTaskTempIds: ['work'], relatedMaterialTempIds: names.map((_, i) => 'm' + i),
    }],
  }
}

const request = '请于' + when + '前填写信息表并上传证件照。'
const pair = source => fixture(source, '填写', '信息表和证件照', ['信息表', '证件照'])

test('recovers a missing second instruction only from its own unique and required material citation', () => {
  const raw = pair(request)
  raw.evidence = [{ id: 'ref', quotedText: request.split('并')[0] }, { id: 'upload', quotedText: '上传证件照' }]
  Object.assign(raw.standaloneTasks[0], { title: '填写信息表', actionObject: '信息表', materialTempIds: ['m0'] })
  Object.assign(raw.materials[1], { relatedTaskTempIds: [], evidenceIds: ['upload'] })
  const result = normalize(raw, request)
  const [, extra] = result.standaloneTasks
  assert.equal(extra.title, '上传证件照')
  assert.deepEqual(extra.evidenceIds, ['upload'])
  assert.deepEqual(result.materials[1].relatedTaskTempIds, [extra.tempId])
  assert.deepEqual(result.timePoints[0].relatedTaskTempIds, ['work', extra.tempId])
  assert.deepEqual(normalize(result, request), result)
  assert.ok(!validateRecognitionQuality(result, request).issues.some(i => i.severity === 'error'))
  for (const change of [
    value => { value.evidence[1].quotedText = '证件照' },
    value => { value.materials[1].selected = false },
    value => { value.materials[1].required = false },
    value => { value.timePoints.push({ ...value.timePoints[0], tempId: 'other-time', relatedTaskTempIds: [] }) },
  ]) {
    const changed = structuredClone(raw)
    change(changed)
    assert.equal(normalize(changed, request).standaloneTasks.length, 1, String(change))
  }
})

test('preserves two literal actions hidden in one selected row, with one deadline and independent material links', () => {
  const result = normalize(pair(request), request)
  const [first, second] = result.standaloneTasks
  assert.deepEqual(result.standaloneTasks.map(t => t.title), ['填写信息表', '上传证件照'])
  assert.ok(first.selected && second.selected)
  assert.deepEqual([first.materialTempIds, second.materialTempIds], [['m0'], ['m1']])
  assert.deepEqual(result.materials.map(m => m.relatedTaskTempIds), [[first.tempId], [second.tempId]])
  assert.deepEqual(result.timePoints[0].relatedTaskTempIds, [first.tempId, second.tempId])
  assert.deepEqual(second.timePointTempIds, ['point'])
  assert.deepEqual(second.evidenceIds, ['ref'])
  assert.deepEqual(normalize(result, request), result)
  assert.ok(!validateRecognitionQuality(result, request).issues.some(i => i.severity === 'error'))
})

test('leaves a single action, exclusions, uncertain ownership, unsupported instructions or a second deadline alone', () => {
  for (const source of [request.replace('并上传', '及'), request.replace('并上传', '或上传'), '如入选，' + request,
    '示例：' + request, request.replace('并上传', '并可选上传'), request.replace('并上传', '并在次日上传'),
    request.replace('请于', '请老师于'), request.replace('前填写', '后填写')]) {
    assert.equal(normalize(pair(source), source).standaloneTasks.length, 1, source)
  }
  for (const change of [
    raw => { raw.materials[1].required = false },
    raw => { raw.materials[0].relatedTaskTempIds = ['another'] },
    raw => { raw.evidence[0].quotedText = '填写信息表' },
    raw => { raw.timePoints[0].needsConfirmation = true },
    raw => { raw.standaloneTasks[0].selected = false },
    raw => { raw.standaloneTasks[0].dependencyTempIds = ['another'] },
    raw => { raw.conflicts = [{ message: '提交有改动' }] },
  ]) {
    const raw = pair(request)
    change(raw)
    assert.equal(normalize(raw, request).standaloneTasks.length, 1, String(change))
  }
})

const notice = when + '在报告厅参加写作讲座，请携带校园卡。'
function meeting(source) {
  const raw = fixture(source, '携带', '校园卡', ['校园卡'])
  Object.assign(raw.timePoints[0], { type: 'event_start', rawText: when })
  raw.events = [{ tempId: 'lecture', title: '写作讲座', startTimePointTempId: 'point',
    inferenceLevel: 'explicit', evidenceIds: ['ref'] }]
  raw.standaloneTasks[0].dependencyTempIds = ['lecture']
  return raw
}

test('a carry task can cite its own confirmed occasion without requiring a phantom prerequisite', () => {
  const raw = meeting(notice)
  raw.evidence = [{ id: 'ref', quotedText: '请携带校园卡' }, { id: 'ev', quotedText: notice.split('，')[0] }]
  raw.events[0].evidenceIds = ['ev']
  raw.timePoints[0].evidenceIds = ['ev']
  const result = normalize(raw, notice)
  assert.ok(result.standaloneTasks[0].selected)
  assert.deepEqual(result.standaloneTasks[0].dependencyTempIds, [])
  assert.deepEqual(result.standaloneTasks[0].timePointTempIds, ['point'])
  assert.equal(result.events[0].startTimePointTempId, 'point')
  assert.ok(!result.ambiguities.some(a => a.field === '前置任务'))
  assert.deepEqual(normalize(result, notice), result)
})

test('genuine or ambiguous prerequisites, optional attendance and unavailable evidence still require review', () => {
  for (const change of [
    raw => { raw.standaloneTasks[0].dependencyTempIds = ['unknown'] },
    raw => { raw.standaloneTasks[0].dependencyTempIds.push('unknown') },
    raw => { raw.standaloneTasks[0].selected = false },
    raw => { raw.events[0].selected = false },
    raw => { raw.timePoints[0].needsConfirmation = true },
    raw => { raw.timePoints[0].relatedTaskTempIds = [] },
    raw => { raw.events.push({ ...raw.events[0], tempId: 'other' }) },
    raw => { raw.materials[0].evidenceIds = [] },
    raw => { raw.evidence[0].quotedText = '请携带校园卡' },
    raw => { raw.materials[0].selected = false },
  ]) {
    const raw = meeting(notice)
    change(raw)
    const result = normalize(raw, notice)
    assert.equal(result.standaloneTasks[0].selected, false, String(change))
    assert.ok(result.ambiguities.some(a => a.field === '前置任务'), String(change))
  }
  for (const source of ['若有空，' + notice, '已报名的同学' + notice, notice.replace('请携带', '会后请携带'),
    notice.replace('请携带', '无须携带'), notice.replace('请携带', '请志愿者携带')]) {
    const result = normalize(meeting(source), source)
    assert.ok(result.ambiguities.some(a => a.field === '前置任务'), source)
  }
})
