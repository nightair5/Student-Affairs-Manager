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

test('a filing deadline belongs to the formal form, not to the receipt or preparatory work', () => {
  const name = '竞赛确认单'
  const verb = '填写'
  const p = timePoint('task_deadline', when)
  const src = when + '前填写竞赛确认单。'
  assert.equal(run(src, task(verb, name), p).timePoints[0].type, 'submission_deadline')
  for (const prefix of ['无需', '如果只是练习，', '纸质材料要求', '样例']) {
    assert.equal(run(prefix + src, task(verb, name), p).timePoints[0].type, 'task_deadline')
  }
  for (const other of [src + '次日再提交。', src + '次日上传。', src + '之后找老师签字。']) {
    assert.equal(run(other, task(verb, name), p).timePoints[0].type, 'task_deadline')
  }
  assert.equal(run(src, task('领取', name), p).timePoints[0].type, 'task_deadline')
  assert.equal(run(src, task(verb, name), { ...p, type: 'event_start' }).timePoints[0].type, 'event_start')
})

test('retain a working form without assuming what the signature certifies or losing the source on replay', () => {
  const one = '请领取实训申请表', two = '找指导老师签字'
  const first = { ...task('领取', '实训申请表'), timePointTempIds: [] }
  const last = { ...task('完成', '老师签字'), tempId: 's', evidenceIds: ['sign'], timePointTempIds: [] }
  const src = one + '，' + two + '。'
  const check = (prefix = '', extra = {}) => run(prefix + src, null, null, {
    standaloneTasks: [first, last], evidence: [evidence('e', one), evidence('sign', two)], timePoints: [], ...extra,
  })
  const result = check()
  const [form] = result.materials
  assert.equal(form.name, first.actionObject)
  assert.equal(form.selected, false)
  assert.deepEqual(form.evidenceIds, ['e'])
  assert.deepEqual(form.relatedTaskTempIds, [first.tempId])
  assert.deepEqual(result.standaloneTasks[1].materialTempIds, [])
  assert.deepEqual(normalizeRecognitionResult(result, src, ref).materials, result.materials)
  assert.equal(check('该表仅供参考。').materials.length, 0)
  assert.equal(check('', { standaloneTasks: [first] }).materials.length, 0)
  assert.equal(check('', { standaloneTasks: [first, last, { ...first, tempId: 'dup', actionObject: '其他审批单' }] }).materials.length, 0)
})

test('an unchanged, separately quoted hand-in is reviewable without borrowing a revised deadline', () => {
  const one = '研究计划提交时间由3月1日调整至' + when
  const two = '其余材料截止仍为4月8日'
  const t = task('提交', '研究计划')
  const p = timePoint('submission_deadline', when)
  const q = { ...timePoint('submission_deadline', '4月8日', []), tempId: 'q', evidenceIds: ['other'],
    normalizedValue: '2027-04-08', precision: 'date_only' }
  const src = one + '；' + two + '。'
  const check = (wording = two, changes = {}) => run(one + '；' + wording + '。', t, p, {
    evidence: [evidence('e', one), evidence('other', wording)], timePoints: [p, q], ...changes,
  })
  const result = check()
  const [original, extra] = result.standaloneTasks
  assert.equal(original.tempId, 't')
  assert.deepEqual(original.timePointTempIds, ['p'])
  assert.equal(extra.inferenceLevel, 'strong_inference')
  assert.equal(extra.selected, false)
  assert.deepEqual(extra.evidenceIds, ['other'])
  assert.deepEqual(extra.timePointTempIds, ['q'])
  assert.deepEqual(result.timePoints[1].relatedTaskTempIds, [extra.tempId])
  assert.deepEqual(result.timePoints[1].relatedMaterialTempIds, extra.materialTempIds)
  assert.equal(result.materials[0].selected, false)
  assert.equal(result.timePoints[1].selected, false)
  assert.ok(!validateRecognitionQuality(result, src).issues.some(i => i.code === 'INVALID_REFERENCE'))
  const again = normalizeRecognitionResult(result, src, ref)
  assert.equal(again.standaloneTasks.length, 2)
  assert.equal(again.timePoints[1].selected, false)
  for (const other of ['其余材料截止未定', '如果补交，' + two, '请老师确认' + two, '其余材料无需提交']) {
    assert.equal(check(other).standaloneTasks.length, 1)
  }
  assert.equal(check(two, { timePoints: [p, { ...q, needsConfirmation: true }] }).standaloneTasks.length, 1)
  assert.equal(check(two, { timePoints: [p, { ...q, relatedTaskTempIds: ['t'] }] }).standaloneTasks.length, 1)
  assert.equal(check(two, { timePoints: [p, { ...q, type: 'event_start' }] }).standaloneTasks.length, 1)
})

test('unresolved prerequisites are explicit questions, surviving references and evidence remain intact', () => {
  const first = { ...task('阅读', '培训手册'), tempId: 'read', timePointTempIds: [] }
  const last = { ...task('提交', '读书报告'), dependencyTempIds: ['attend', 'read'] }
  const src = '阅读培训手册，培训结束后提交读书报告。'
  const result = run(src, null, null, { standaloneTasks: [first, last], timePoints: [] })
  const followup = result.standaloneTasks[1]
  assert.deepEqual(followup.dependencyTempIds, ['read'])
  assert.deepEqual(followup.evidenceIds, ['e'])
  assert.equal(followup.selected, false)
  assert.equal(result.quality.needsHumanReview, true)
  assert.ok(result.quality.reviewReasons.some(s => s.includes('前置事项')))
  assert.ok(result.ambiguities.some(a => a.field === '前置任务' && a.evidenceIds.includes('e') && a.message.includes(last.title)))
  const again = normalizeRecognitionResult(result, src, ref)
  assert.equal(again.standaloneTasks[1].selected, false)
  assert.deepEqual(again.ambiguities, result.ambiguities)
  assert.ok(!validateRecognitionQuality(again, src).issues.some(i => i.code === 'INVALID_REFERENCE'))
  const broken = structuredClone(result)
  broken.standaloneTasks[1].dependencyTempIds.push('missing')
  assert.ok(validateRecognitionQuality(broken, src).issues.some(i => i.code === 'INVALID_REFERENCE' && i.severity === 'error'))
})
