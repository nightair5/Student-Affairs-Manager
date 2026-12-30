import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeRecognitionResult } from './recognition.mjs'
import { refinePredicate } from './action-predicate.mjs'

const subject = '图书证补办申请'
const list = subject + '材料包括学生证和照片'
const deadline = '申请受理至10月18日'
function example({ name = subject, quotes = [list, deadline], source = quotes.join('。'), fields = {}, others = [] } = {}) {
  const task = Object.freeze({ tempId: 't', title: '提交' + name + '材料', actionVerb: '提交',
    actionObject: name + '材料（学生证和照片）', description: '学生证和照片齐备后办理。',
    selected: true, inferenceLevel: 'explicit', hierarchyType: 'task', parentTempId: null,
    materialTempIds: ['a', 'b'], timePointTempIds: ['d'], ...fields })
  const materials = [
    { tempId: 'a', name: '学生证', required: true },
    { tempId: 'b', name: '照片', required: true },
    { tempId: 'c', name: '推荐信', required: false },
  ]
  return refinePredicate(task, quotes, { source, tasks: [task, ...others], materials })
}

test('distinguishes an application window from an instruction to submit its attachments', () => {
  const result = example({ source: list + '，推荐信由申请人自愿附上。' + deadline })
  assert.deepEqual(result, { actionVerb: '完成', actionObject: subject, title: '完成' + subject,
    selected: false, inferenceLevel: 'strong_inference', userConfirmationRequired: true })
})

test('keeps filing documents attached to one inferred procedure', () => {
  const name = '出行登记'
  const result = example({ name, quotes: [name + '所需材料为学生证和照片，各两份。', '登记手续应于12月6日前办结。'] })
  assert.deepEqual(result, { actionVerb: '办理', actionObject: name, title: '办理' + name,
    selected: false, inferenceLevel: 'strong_inference', userConfirmationRequired: true })
})

test('recognizes a processing deadline when materials come first', () => {
  const name = '助学金复核'
  assert.equal(example({ name, quotes: [name + '所需材料：学生证和照片', '办理期限10月21日前'] })?.title, '办理助学金复核')
})

for (const [label, args] of [
  ['another task', { others: [{ tempId: 't2' }] }],
  ['explicit document submission', { source: [list, deadline, '请上传两份材料'].join('。') }],
  ['separate hand-in', { source: [list, '照片请交负责人', deadline].join('。') }],
  ['delegated action', { source: [list, deadline, '由班长代办'].join('。') }],
  ['outdated deadline', { source: [list, deadline, '时间变更'].join('。') }],
  ['withdrawal', { source: list + '。' + deadline + '。此要求取消' }],
  ['different procedure', { quotes: [list, '实习申请截止10月21日'] }],
  ['optional application', { quotes: [list, '自愿申请', deadline] }],
  ['missing date evidence', { quotes: [list], source: list + '。' + deadline }],
  ['unsupported citation', { source: list }],
  ['only an attachment deadline', { quotes: [list, '材料截止10月1日前'] }],
  ['only a processing mention', { quotes: [list, '办理期限待定'] }],
  ['several deadlines', { quotes: [list, deadline, '办理期限10月21日前'] }],
  ['non-specific date', { quotes: [list, '申请受理至月日'] }],
  ['unsupported document', { fields: { materialTempIds: ['a', 'nonexistent'] } }],
  ['unsupported details', { fields: { actionObject: subject + '材料（额外证明）' } }],
  ['missing link', { fields: { timePointTempIds: [] } }],
  ['subtask', { fields: { parentTempId: 'form' } }],
  ['meaningful qualifiers', { fields: { title: '如有需要提交' + subject + '材料' } }],
  ['unchecked proposal', { fields: { selected: false } }],
]) {
  test('preserves the original task for ' + label, () => assert.equal(example(args), null))
}

test('the normalized proposal keeps the original filing, documents, citations and deadline linked', () => {
  const source = '社团登记所需材料为学生证和照片。登记手续应于12月6日前办结。'
  const task = { tempId: 't', title: '提交社团登记材料', actionVerb: '提交', actionObject: '社团登记材料',
    description: '学生证和照片均需备齐。', selected: true, inferenceLevel: 'explicit',
    materialTempIds: ['a', 'b'], timePointTempIds: ['d'], evidenceIds: ['q'] }
  const normalized = normalizeRecognitionResult({
    schemaVersion: '2.0', sourceSummary: { requiresAction: true }, projectMatch: { decision: 'standalone_task' },
    standaloneTasks: [task], evidence: [{ id: 'q', quotedText: source }],
    materials: ['学生证', '照片'].map((name, i) => ({ name, tempId: i ? 'b' : 'a', required: true,
      relatedTaskTempIds: ['t'], evidenceIds: ['q'] })),
    timePoints: [{ tempId: 'd', type: 'submission_deadline', rawText: '12月6日前', precision: 'date_only',
      normalizedValue: '2027-12-06', relatedTaskTempIds: ['t'], evidenceIds: ['q'] }],
  }, source, '2027-09-01T10:00:00+08:00')
  assert.equal(normalized.standaloneTasks.length, 1)
  const [proposal] = normalized.standaloneTasks
  assert.equal(proposal.title, '办理社团登记')
  assert.equal(proposal.selected, false)
  for (const key of ['tempId', 'description', 'timePointTempIds', 'materialTempIds', 'evidenceIds']) {
    assert.deepEqual(proposal[key], task[key])
  }
  assert.equal(normalized.timePoints[0].type, 'task_deadline')
  assert.equal(normalized.timePoints[0].normalizedValue, '2027-12-06')
  for (const item of [...normalized.materials, ...normalized.timePoints]) assert.deepEqual(item.relatedTaskTempIds, ['t'])
  assert.equal(normalized.evidence[0].quotedText, source)
})
