import assert from 'node:assert/strict'
import test from 'node:test'
import { validateRecognitionQuality } from './recognition-quality.mjs'
import { mergeRecognitionRepair, RECOGNITION_REPAIR_PATCH_VERSION } from './recognition-repair.mjs'
import { createWorker } from './worker.mjs'

// Synthetic notices only. No listener or network-backed provider is used.
const source = '评审意见公布日期待定，公布后两天内交反馈。接收地点在前台。'
const evidence = [
  { id: 'shared', quotedText: '评审意见公布日期待定，公布后两天内交反馈' },
  { id: 'desk', quotedText: '接收地点在前台' },
]
function point(tempId, type, rawText, precision, evidenceIds = ['shared']) {
  return { tempId, type, rawText, precision, evidenceIds, normalizedValue: null, needsConfirmation: true,
    relatedTaskTempIds: [], relatedMaterialTempIds: [] }
}
const due = point('due', 'task_deadline', '公布后两天内', 'relative')
const release = point('release', 'result_announcement', '公布日期待定', 'vague')
const base = {
  schemaVersion: '2.0', sourceSummary: { requiresAction: true }, projectMatch: { decision: 'standalone_task' },
  milestones: [], standaloneTasks: [], events: [], materials: [], timePoints: [due, release],
  evidence, ambiguities: [], conflicts: [], ignoredContent: [],
}
function ask(id, field, evidenceIds = ['shared'], message = '请核对' + field) {
  return { id, field, evidenceIds, message, options: [] }
}
const dueQuestion = ask('q-due', '反馈截止时间')
const releaseQuestion = ask('q-release', '公布日期')
const report = result => validateRecognitionQuality(result, source)
const missing = result => report(result).issues.filter(issue => issue.code === 'MISSING_TIME_AMBIGUITY').map(issue => issue.entityId)
const merge = (start, candidate, issues = report(start)) => mergeRecognitionRepair(start, candidate, issues, source)

test('a venue, channel or eligibility question sharing a citation cannot confirm any time', () => {
  const original = JSON.stringify(base)
  for (const field of ['地点', '提交渠道', '提交方式', '参加资格', '联系地址', '场地']) {
    const candidate = { ...base, ambiguities: [ask('q', field, ['shared'], '请确认具体时间所对应的' + field)] }
    assert.deepEqual(missing(candidate), ['due', 'release'])
    assert.deepEqual(merge(base, candidate).ambiguities, [])
  }
  assert.equal(JSON.stringify(base), original)
})

test('time questions are one-to-one and a general question can be reassigned to the remaining role', () => {
  assert.deepEqual(missing({ ...base, ambiguities: [dueQuestion] }), ['release'])
  assert.deepEqual(missing({ ...base, ambiguities: [releaseQuestion] }), ['due'])
  const generic = ask('q-any', '具体时间')
  assert.equal(missing({ ...base, ambiguities: [generic] }).length, 1)
  for (const ambiguities of [[generic, dueQuestion], [dueQuestion, generic], [releaseQuestion, dueQuestion]]) {
    const result = merge(base, { ...base, ambiguities })
    assert.deepEqual(missing(result), [])
    assert.equal(result.ambiguities.length, 2)
  }
})

test('an ambiguity needs a non-empty, valid and corresponding source reference', () => {
  for (const refs of [[], ['missing'], ['desk'], ['shared', 'missing']]) {
    const candidate = { ...base, ambiguities: [ask('q', '反馈截止时间', refs)] }
    assert.deepEqual(missing(candidate), ['due', 'release'])
    assert.deepEqual(merge(base, candidate).ambiguities, [])
  }
  const unsupported = { ...base, evidence: [{ id: 'shared', quotedText: '不存在的文字' }], ambiguities: [dueQuestion] }
  assert.deepEqual(missing(unsupported), ['due', 'release'])
  assert.ok(report(unsupported).issues.some(issue => issue.code === 'EVIDENCE_NOT_SUPPORTED'))
  assert.ok(report({ ...base, ambiguities: [ask('empty', '时间', [])] }).issues
    .some(issue => issue.code === 'MISSING_EVIDENCE' && issue.entityId === 'empty'))
})

test('same wording on different cited clauses is valid, duplicates cannot replace a different issue', () => {
  const start = { ...base, evidence: [{ id: 'a', quotedText: due.rawText }, { id: 'b', quotedText: release.rawText }],
    timePoints: [{ ...due, evidenceIds: ['a'] }, { ...release, evidenceIds: ['b'] }] }
  const questions = [ask('first', '时间', ['a']), ask('duplicate', '时间', ['a']), ask('second', '时间', ['b'])]
  const result = merge(start, { ...start, ambiguities: questions })
  assert.deepEqual(result.ambiguities.map(q => q.id), ['first', 'second'])
  assert.deepEqual(missing(result), [])
})

test('one authorized time repair does not admit unrelated additions or rewrite an existing question', () => {
  const start = { ...base, ambiguities: [dueQuestion] }
  const candidate = { ...base, ambiguities: [
    ask(dueQuestion.id, '公布日期'), ask('wrong', '地点'), ask('other', '反馈截止时间'), releaseQuestion, ask('extra', '时间'),
  ] }
  assert.deepEqual(merge(start, candidate).ambiguities, [dueQuestion, releaseQuestion])
  assert.deepEqual(merge(start, candidate, { issues: [] }), start)
})

test('new materials, events and time points cannot use empty, unknown or invented evidence', () => {
  const start = { ...base, timePoints: [], evidence: [] }
  const issues = ['MISSING_MATERIAL', 'MISSING_EVENT', 'MISSING_TIMEPOINT'].map(code => ({ code, repairable: true }))
  const build = (evidenceIds, quote) => merge(start, { ...start,
    evidence: [{ id: 'claim', quotedText: quote }],
    materials: [{ tempId: 'm', name: '反馈', evidenceIds, relatedTaskTempIds: [] }],
    events: [{ tempId: 'e', title: '评审意见公布', evidenceIds }],
    timePoints: [{ ...release, evidenceIds }],
  }, { issues })
  for (const [ids, quote] of [[[], source], [['x'], source], [['claim', 'other'], source],
    [['claim'], ''], [['claim'], '  '], [['claim'], '未出现']]) {
    const result = build(ids, quote)
    assert.deepEqual([result.materials, result.timePoints, result.events], [[], [], []])
    if (!quote.trim() || !source.includes(quote)) assert.deepEqual(result.evidence, [])
  }
  const accepted = build(['claim'], evidence[0].quotedText)
  assert.deepEqual([accepted.materials.length, accepted.timePoints.length, accepted.events.length], [1, 1, 1])
})

test('only the flagged point can lose false precision and the replacement must still have evidence', () => {
  const incorrect = { ...due, normalizedValue: '2027-01-03', needsConfirmation: false }
  const exact = { ...release, precision: 'exact', normalizedValue: '2027-01-01', needsConfirmation: false }
  const start = { ...base, timePoints: [incorrect, exact] }
  const candidate = { ...base, ambiguities: [releaseQuestion, dueQuestion] }
  const fixed = merge(start, candidate)
  assert.deepEqual(fixed.timePoints, [due, exact])
  assert.deepEqual(fixed.ambiguities, [dueQuestion])
  const empty = { ...candidate, timePoints: [{ ...due, evidenceIds: [] }] }
  assert.deepEqual(merge(start, empty).timePoints, [incorrect, exact])
})

test('worker performs a single repair even if the patch is unsupported or off topic', async () => {
  let requests = 0
  const patch = {
    contractVersion: RECOGNITION_REPAIR_PATCH_VERSION, issueCodes: ['MISSING_TIME_AMBIGUITY'],
    evidence: [], materials: [], events: [], timePoints: [], taskReferenceUpdates: [],
    ambiguities: [ask('a', '具体时间', ['absent']), ask('b', '提交渠道')],
  }
  const worker = createWorker({ fetcher: async () => {
    const content = JSON.stringify(++requests === 1 ? base : patch)
    return Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 31, completion_tokens: 14 } })
  } })
  const origin = 'http://127.0.0.1:38003'
  const response = await worker.fetch(new Request(origin + '/api/deepseek/extract', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: source, sourceType: 'text', referenceTime: '2026-12-30T00:00:00Z' }),
  }), { DEEPSEEK_API_KEY: 'server-only-test-key-with-length' })
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(requests, 2)
  assert.equal(payload.repair.attempted, true)
  assert.equal(payload.repair.applied, false)
  assert.deepEqual(payload.result.ambiguities, [])
  assert.deepEqual(missing(payload.result), ['due', 'release'])
  assert.equal(payload.result.quality.needsHumanReview, true)
})
