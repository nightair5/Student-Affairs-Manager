import assert from 'node:assert/strict'
import test from 'node:test'
import { validateRecognitionQuality } from './recognition-quality.mjs'
import { mergeRecognitionRepair, RECOGNITION_REPAIR_PATCH_VERSION } from './recognition-repair.mjs'
import { createWorker } from './worker.mjs'
import { normalizeRecognitionResult } from './recognition.mjs'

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

const reference = '2027-03-04T20:00:00Z'
test('a bare participation choice is not a second duty and the event is not preselected', () => {
  const event = { tempId: 'ev', title: '陶艺体验课', selected: true, inferenceLevel: 'explicit', evidenceIds: ['shared'] }
  const task = { tempId: 'enroll', title: '报名陶艺体验课', actionVerb: '报名', actionObject: '陶艺体验课',
    selected: true, inferenceLevel: 'explicit', evidenceIds: ['shared'] }
  const check = (line, changes = {}) => normalizeRecognitionResult({ ...base,
    timePoints: [], standaloneTasks: [task], events: [event], evidence: [{ id: 'shared', quotedText: line }], ...changes,
  }, line, reference)
  const line = '陶艺体验课安排在周六，本次活动自愿报名。'
  const result = check(line)
  assert.equal(result.standaloneTasks.length, 0)
  assert.equal(result.events[0].selected, false)
  assert.equal(result.evidence[0].quotedText, line)
  const concrete = check(line + '通过课程平台填写登记表。')
  assert.equal(concrete.standaloneTasks[0].selected, false)
  assert.equal(concrete.events[0].selected, false)
  const due = { ...point('cutoff', 'registration_deadline', '周五', 'vague'), relatedTaskTempIds: ['enroll'] }
  assert.equal(check(line, { timePoints: [due] }).standaloneTasks[0].selected, false)
  assert.equal(check(line, { events: [] }).standaloneTasks[0].selected, false)
  const required = check('所有学员都须报名陶艺体验课。')
  const denied = check('陶艺体验课并非自愿参加，全员必须参加。')
  assert.equal(denied.events[0].selected, true)
  const split = check(line, { events: [{...event, evidenceIds: ['activity']}],
    evidence: [{id: 'activity', quotedText: '陶艺体验课安排在周六'}, {id: 'shared', quotedText: '本次活动自愿报名'}] })
  assert.equal(split.events[0].selected, false)
  assert.equal(split.standaloneTasks[0].selected, false)
  assert.equal(required.events[0].selected, true)
  assert.equal(required.standaloneTasks[0].selected, true)
})

test('voluntary attendance does not change independent required tasks or other events', () => {
  const line = '陶艺体验课自愿参加。'
  const other = '全体参加班会并提交学期总结。'
  const result = normalizeRecognitionResult({ ...base, evidence: [{ id: 'one', quotedText: line }, { id: 'two', quotedText: other }],
    events: [{ title: '陶艺体验课', evidenceIds: ['one'] }, { title: '班会', evidenceIds: ['two'] }],
    standaloneTasks: [{ title: '提交学期总结', actionVerb: '提交', actionObject: '学期总结', evidenceIds: ['two'] }],
  }, line + other, reference)
  assert.deepEqual(result.events.map(item => item.selected), [false, true])
  assert.equal(result.standaloneTasks[0].selected, true)
})

test('a delivery verb alone is never shown as a submission destination', () => {
  const channels = ['上传', ' 提交 ', '发送', '未说明', '学院系统', '课程平台上传区']
  const result = normalizeRecognitionResult({ ...base, materials: channels.map((submissionChannel, i) => ({
    tempId: 'art-' + i, name: '练习' + i, submissionChannel, evidenceIds: ['shared'],
  })) }, source, reference)
  assert.deepEqual(result.materials.map(m => m.submissionChannel), [null, null, null, null, '学院系统', '课程平台上传区'])
})

function noon(text, rawText = '4月6日中午', changes = {}, now = reference, zone = 'Asia/Shanghai') {
  return normalizeRecognitionResult({ ...base,
    timePoints: [point('paper', 'submission_deadline', rawText, 'vague')],
    evidence: [{ id: 'shared', quotedText: rawText }], ...changes,
  }, text, now, zone).timePoints[0]
}

test('a uniquely cited noon is a reviewable suggestion with Shanghai calendar boundaries', () => {
  for (const text of ['场次｜4月6日中午｜交表', '3月8日完成初稿，4月6日中午交定稿。']) {
    assert.equal(noon(text).normalizedValue, '2027-04-06T12:00:00+08:00')
  }
  assert.equal(noon('3月8日，4月6日中午交定稿。').normalizedValue, null)
  const found = noon('3月8日交提纲。4月6日中午：上传研究笔记。')
  assert.equal(found.normalizedValue, '2027-04-06T12:00:00+08:00')
  assert.equal(found.precision, 'exact')
  assert.equal(found.needsConfirmation, true)
  assert.equal(found.selected, false)
  assert.deepEqual(found.evidenceIds, ['shared'])
  assert.equal(noon('2028年2月29日中午前交记录。', '2028年2月29日中午前', {}, 'invalid').normalizedValue, '2028-02-29T12:00:00+08:00')
  assert.equal(noon('1月4日中午交记录。', '1月4日中午', {}, '2027-12-31T17:00:00Z').normalizedValue, '2028-01-04T12:00:00+08:00')
})

test('a bare or partial noon quote never overrides uncertainty or a different clock', () => {
  for (const text of ['4月6日中午1点交表', '4月6日中午一点交表', '4月6日中午左右交表', '4月6日中午前后交表',
    '约4月6日中午交表', '4月6日中午交表。后续延期。', '4月6日中午或7日交表', '4月6日中午交表，改为11点',
    '4月6日中午交表。4月6日中午交档案。', '4月6日中午交表（纽约时间）', '14月6日中午交表', '4月7日中午交表']) {
    assert.equal(noon(text).normalizedValue, null, text)
  }
  for (const raw of ['中午', '2月30日中午', '12月8日中午', '2027年2月29日中午']) assert.equal(noon(raw, raw).normalizedValue, null)
  const text = '4月6日中午交表。'
  assert.equal(noon(text, undefined, {}, '2027-03-04T20:00:00').normalizedValue, null)
  assert.equal(noon(text, undefined, {}, '2027-02-31T20:00:00Z').normalizedValue, null)
  assert.equal(noon(text, undefined, {}, reference, 'Asia/Tokyo').normalizedValue, null)
  assert.equal(noon(text, undefined, { evidence: [{ id: 'shared', quotedText: '交表' }] }).normalizedValue, null)
  assert.equal(noon(text, undefined, { conflicts: [{ message: '时间冲突' }] }).normalizedValue, null)
  const otherZone = { ...point('paper', 'submission_deadline', '4月6日中午', 'vague'), timezone: 'Asia/Tokyo' }
  assert.equal(noon(text, undefined, { timePoints: [otherZone] }).normalizedValue, null)
  const existing = { ...otherZone, timezone: 'Asia/Shanghai', normalizedValue: '2027-04-06T12:30:00+08:00', precision: 'exact' }
  assert.equal(noon(text, undefined, { timePoints: [existing] }).normalizedValue, existing.normalizedValue)
})

test('only an unowned public display window with an explicit exemption is removed', () => {
  const period = '奖项公示期为5月1日至5月6日。'
  const start = point('from', 'event_start', '5月1日', 'vague')
  const end = point('to', 'event_end', '5月6日', 'vague')
  const check = (suffix, changes = {}) => normalizeRecognitionResult({ ...base, sourceSummary: { requiresAction: false },
    timePoints: [start, end], evidence: [{ id: 'shared', quotedText: period + suffix }], ...changes,
  }, period + suffix, reference)
  const exempt = '学生无需办理任何手续。'
  assert.deepEqual(check(exempt).timePoints, [])
  assert.deepEqual(check('不要求个人提交或回复。').timePoints, [])
  assert.equal(check('不要求个人提交或回复。补充材料仍须办理。').timePoints.length, 2)
  assert.deepEqual(check('本通知无需学生办理事项。').timePoints, [])
  for (const suffix of ['如有异议可在此期间反映。', '请提交补充材料。', '仍需签字。', '5月1日有说明会。']) {
    assert.equal(check(exempt + suffix).timePoints.length, 2)
  }
  for (const change of [{ sourceSummary: { requiresAction: true } }, { events: [{ title: '说明会', startTimePointTempId: 'from' }] },
    { timePoints: [start, { ...end, type: 'task_deadline' }] }, { timePoints: [{ ...start, relatedTaskTempIds: ['related'] }, end] },
    { standaloneTasks: [{ title: '办理手续', evidenceIds: ['shared'] }] }, { evidence: [] }]) {
    assert.equal(check(exempt, change).timePoints.length, 2)
  }
})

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
