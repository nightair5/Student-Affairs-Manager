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
  const leading = '请于' + when + '前' + title + '。'
  for (const raw of [when, when + '前']) {
    const split = run(leading, t, timePoint('submission_deadline', raw), { materials })
    checkLinks(split, leading)
    assert.deepEqual(split.standaloneTasks.map(row => row.title), ['绘制一幅海报', '附版权声明'])
    assert.deepEqual(normalizeRecognitionResult(split, leading, ref).standaloneTasks, split.standaloneTasks)
  }
  for (const other of ['如入选，' + leading, leading + when + '提醒', leading.replace('并附', '和'), leading.replace('前', '后'), '示例：' + leading]) {
    assert.equal(run(other, t, p, { materials }).standaloneTasks.length, 1)
  }
  for (const changed of ['提交海报和版权声明', '绘制一幅海报并可选附版权声明', '无需' + title, '绘制一幅海报并附版权声明或来源说明']) {
    assert.equal(run(src.replace(title, changed), { ...t, title: changed }, p, { materials }).standaloneTasks.length, 1)
  }
  assert.equal(run(src, t, p, { materials: [materials[0], { ...materials[1], required: false }] }).standaloneTasks.length, 1)
})

test('a conditional request to present and hand in preserves the condition and excludes reference documents', () => {
  const line = '办理场地借用时，须出示工作证并递交场地预约单。'
  const background = '附件《区域图》仅供参考，无需提交。'
  const materials = ['工作证', '场地预约单'].map((name, i) => ({
    tempId: 'm' + i, name, evidenceIds: ['q' + i], relatedTaskTempIds: ['t'], required: true,
  }))
  const t = { ...task('办理', '场地借用'), inferenceLevel: 'strong_inference', selected: false,
    timePointTempIds: [], materialTempIds: ['m0', 'm1'], description: line }
  const parse = (source, list = materials, citation = line) => run(source, t, null, {
    evidence: [evidence('e', citation), evidence('q0', '出示工作证'), evidence('q1', '递交场地预约单')],
    materials: list, timePoints: [],
  })
  const result = parse(line + background)
  for (const view of [result, normalizeRecognitionResult(result, line + background, ref)]) {
    assert.deepEqual(view.standaloneTasks.map(row => row.title), ['出示工作证', '递交场地预约单'])
    view.standaloneTasks.forEach((row, i) => {
      assert.equal(row.description, line)
      assert.equal(row.selected, false)
      assert.equal(row.inferenceLevel, 'strong_inference')
      assert.deepEqual(row.materialTempIds, ['m' + i])
      assert.deepEqual(view.materials[i].relatedTaskTempIds, [row.tempId])
    })
    assert.equal(view.materials.length, 2)
  }
  for (const source of ['示例：' + line, line + '也可只交电子版。', line.replace('须', '可选择'), line.replace('并', '或')]) {
    assert.ok(parse(source, materials, source).standaloneTasks.length <= 1)
  }
  assert.equal(parse(line, [materials[0], { ...materials[1], required: false }]).standaloneTasks.length, 1)
  assert.equal(parse(line, materials, '办理场地借用').standaloneTasks.length, 1)
})

test('two separately cited actions on a shared deadline cannot be replaced by two co-submitted documents', () => {
  const a = '同学须撰写实践记录'
  const b = '并同时提交访谈授权书'
  const suffix = '；截止时间：' + when + '。'
  const src = a + '，' + b + suffix
  const p = { ...timePoint('submission_deadline', when), evidenceIds: ['d'], relatedMaterialTempIds: ['m0', 'm1'] }
  const materials = ['实践记录', '访谈授权书'].map((name, i) => ({
    tempId: 'm' + i, name, evidenceIds: ['q' + i], relatedTaskTempIds: ['t'], required: true,
  }))
  const t = { ...task('撰写并提交', '实践记录及访谈授权书', '撰写实践记录并提交访谈授权书'),
    evidenceIds: ['q0', 'q1'], materialTempIds: ['m0', 'm1'] }
  const parse = (source, list = materials) => run(source, t, p, {
    evidence: [evidence('q0', a), evidence('q1', b), evidence('d', suffix.slice(1, -1))], materials: list,
  })
  const result = parse(src)
  checkLinks(result, src)
  assert.deepEqual(result.standaloneTasks.map(row => row.title), ['撰写实践记录', '提交访谈授权书'])
  assert.deepEqual(normalizeRecognitionResult(result, src, ref).standaloneTasks, result.standaloneTasks)
  for (const source of ['无需' + src, src.replace('，并', '，可选，'), src.replace('截止时间', '预计截止时间'),
    '提交实践记录及访谈授权书' + suffix, src + '后续有变更。']) assert.ok(parse(source).standaloneTasks.length <= 1)
  assert.equal(parse(src, [{ ...materials[0], evidenceIds: ['q1'] }, materials[1]]).standaloneTasks.length, 1)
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
  const orphan = check('', { standaloneTasks: [{ ...first, materialTempIds: ['missing'] }, last] })
  assert.deepEqual(orphan.materials, result.materials)
  assert.deepEqual(orphan.standaloneTasks[0].materialTempIds, [form.tempId])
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

function participantDuty(line, { shared = false, other = null, citation = line } = {}) {
  const entry = { ...task('提交', '作品清单'), materialTempIds: ['m'], evidenceIds: ['d'] }
  const general = { ...task('上传', '课堂作业'), tempId: 'u', timePointTempIds: shared ? ['p'] : [],
    materialTempIds: shared ? ['m'] : [] }
  return run(line, entry, timePoint('submission_deadline', when, ['t']), {
    standaloneTasks: [entry, ...(other ? [general] : [])],
    evidence: [evidence('e', line), evidence('d', citation)],
    materials: [{ tempId: 'm', name: '作品清单', relatedTaskTempIds: ['t'], evidenceIds: ['d'] }],
  })
}

test('participant-only hand-ins stay visible but unselected, with a cited scope on replay', () => {
  const duty = '参加者须于' + when + '前提交作品清单'
  const src = '自愿参加摄影讲座，' + duty + '。'
  const result = participantDuty(src, { citation: '提交作品清单' })
  for (const review of [result, normalizeRecognitionResult(result, src, ref)]) {
    assert.equal(review.standaloneTasks.length, 1)
    assert.equal(review.standaloneTasks[0].selected, false)
    assert.equal(review.materials[0].selected, false)
    assert.equal(review.timePoints[0].selected, false)
    assert.equal(review.timePoints[0].normalizedValue, '2027-03-15T12:00:00+08:00')
    const prompts = review.ambiguities.filter(a => a.field === '适用对象')
    assert.equal(prompts.length, 1)
    assert.ok(review.evidence.some(e => e.quote.includes(duty) && prompts[0].evidenceIds.includes(e.id)))
    assert.ok(!validateRecognitionQuality(review, src).issues.some(i => i.code === 'INVALID_REFERENCE'))
  }
})

test('a universal duty and shared resources survive an adjacent participant restriction', () => {
  const line = '全体同学需上传课堂作业，参与者另须提交作品清单。'
  for (const shared of [true, false]) {
    const result = participantDuty(line, { shared, other: true })
    assert.deepEqual(result.standaloneTasks.map(t => t.selected), [false, true])
    assert.equal(result.materials[0].selected, shared)
    assert.equal(result.timePoints[0].selected, shared)
  }
})

test('the name of a required file is not the audience or a recommendation action', () => {
  for (const name of ['推荐表', '参会名单', '联系表']) {
    const source = '自愿参加讲座，参加者须提交' + name + '。'
    const result = run(source, { ...task('提交', name), timePointTempIds: [] }, null)
    assert.equal(result.standaloneTasks[0].selected, false)
    assert.ok(result.ambiguities.some(a => a.field === '适用对象'))
  }
})

test('do not read the recipient, a quoted name or an unrelated clause as the acting group', () => {
  for (const src of ['通知参加者到场，全体同学须提交作品清单。', '请提交作品清单给参与者。', '参加者名单已公示，请提交作品清单。', '请提交作品清单。参加者另须上传课堂作业。']) {
    const result = participantDuty(src)
    assert.equal(result.standaloneTasks[0].selected, true)
    assert.ok(!result.ambiguities.some(a => a.field === '适用对象'))
  }
})

test('specific prompts to prepare are reviewable materials, not assumed to be files or a second task', () => {
  for (const name of ['两道访谈问题', '4个讨论问题']) {
    const line = '请准备' + name + '。'
    const action = { ...task('准备', name), timePointTempIds: [] }
    const result = run(line, action, null)
    for (const view of [result, normalizeRecognitionResult(result, line, ref)]) {
      assert.equal(view.standaloneTasks.length, 1)
      assert.deepEqual(view.materials.map(m => [m.name, m.selected, m.submissionChannel]), [[name, false, null]])
      assert.deepEqual(view.materials[0].relatedTaskTempIds, ['t'])
      assert.deepEqual(view.standaloneTasks[0].materialTempIds, [view.materials[0].tempId])
    }
    for (const prefix of ['无需', '自愿', '不必', '如有兴趣可']) assert.equal(run(prefix + line, action, null).materials.length, 0)
    for (const prefix of ['不要', '没有要求', '不得', '已', '可以']) assert.equal(run(prefix + line.slice(1), action, null).materials.length, 0)
    assert.equal(run(line, action, null, { materials: [{ tempId: 'm', name, evidenceIds: ['e'] }] }).materials.length, 1)
    assert.equal(run('请准备课程讨论。', action, null).materials.length, 0)
  }
  assert.equal(run('请准备讨论问题。', task('准备', '讨论问题'), null).materials.length, 0)
})

test('a revised deadline cites the named subject alongside both dates and stays distinct from other work', () => {
  const subject = '调研计划书'
  const first = '原来4月11日'
  const second = '现在是4月19日'
  const dates = [first, second].map((day, i) => ({ ...timePoint('submission_deadline', day),
    tempId: 'p' + i, normalizedValue: '2027-04-' + (i ? '19' : '11'), precision: 'date_only', evidenceIds: ['e' + i] }))
  const input = {
    schemaVersion: '2.0', sourceSummary: { requiresAction: true }, projectMatch: { decision: 'standalone_task' },
    standaloneTasks: [{ ...task('提交', subject), timePointTempIds: ['p1'], evidenceIds: ['e0', 'e1'] }],
    timePoints: dates, evidence: [evidence('e0', first), evidence('e1', second)],
    conflicts: [{ id: 'c', type: 'deadline', message: '截止有调整', evidenceIds: ['e0', 'e1'], entityTempIds: ['p0', 'p1'] }],
  }
  const notice = subject + '延期，' + first + '，' + second + '。'
  const result = normalizeRecognitionResult(input, notice, ref)
  for (const x of [result, normalizeRecognitionResult(result, notice, ref)]) {
    const cited = x.standaloneTasks[0].evidenceIds.map(id => x.evidence.find(e => e.id === id).quote)
    assert.deepEqual(cited, [first, second, subject + '延期'])
    assert.equal(x.timePoints[0].selected, false)
    assert.deepEqual(x.standaloneTasks[0].timePointTempIds, ['p1'])
  }
  const both = { ...input,
    timePoints: dates.map(date => ({ ...date, relatedMaterialTempIds: ['m'] })),
    standaloneTasks: [{ ...input.standaloneTasks[0], timePointTempIds: ['p1', 'p0'], materialTempIds: ['m'] }],
    materials: [{ tempId: 'm', name: subject, relatedTaskTempIds: ['t'], evidenceIds: ['e1'] }],
  }
  const linked = normalizeRecognitionResult(both, notice, ref)
  for (const view of [linked, normalizeRecognitionResult(linked, notice, ref)]) {
    const entry = view.evidence.find(e => e.quote === subject + '延期')
    assert.ok(entry)
    assert.deepEqual(view.standaloneTasks[0].evidenceIds, ['e0', 'e1', entry.id])
    assert.deepEqual(view.materials[0].evidenceIds, ['e1', entry.id])
    assert.deepEqual(view.standaloneTasks[0].timePointTempIds, ['p1', 'p0'])
    assert.equal(view.timePoints[0].selected, false)
    assert.equal(view.conflicts[0].requiresDecision, true)
  }
  const broken = normalizeRecognitionResult({ ...both, timePoints: dates }, notice, ref)
  assert.deepEqual(broken.materials[0].evidenceIds, ['e1'])
  assert.deepEqual(broken.standaloneTasks[0].evidenceIds, ['e0', 'e1'])
  for (const src of [notice.replace(subject, '其他材料'), notice.replace('延期，', '延期，结课作品'),
    notice.replace('，现在是', '，教案现在是'), '未通知' + notice, notice.replace('延期', '是否延期'), notice + subject + '另交。']) {
    assert.deepEqual(normalizeRecognitionResult(input, src, ref).standaloneTasks[0].evidenceIds, ['e0', 'e1'])
  }
})

test('a quoted document preparation can survive a contradictory information-only label without a guessed date', () => {
  const phrase = '请大家先把实习提纲准备好'
  const source = '教务处近期组织复核，日期另行通知；' + phrase + '。'
  const base = {
    schemaVersion: '2.0', projectMatch: { decision: 'standalone_task' },
    sourceSummary: { requiresAction: true, notificationType: 'information_only', actionReason: '明确要求' + phrase },
    evidence: [evidence('e', phrase)],
  }
  const parse = (raw = base, src = source) => normalizeRecognitionResult(raw, src, ref)
  const result = parse()
  for (const view of [result, parse(result)]) {
    assert.deepEqual(view.standaloneTasks.map(t => t.title), ['准备实习提纲'])
    assert.equal(view.standaloneTasks[0].selected, false)
    assert.equal(view.standaloneTasks[0].inferenceLevel, 'strong_inference')
    assert.deepEqual(view.standaloneTasks[0].evidenceIds, ['e'])
    assert.equal(view.materials[0].selected, false)
    assert.deepEqual(view.materials[0].relatedTaskTempIds, [view.standaloneTasks[0].tempId])
    assert.deepEqual(view.timePoints, [])
    assert.deepEqual(view.events, [])
    assert.equal(view.quality.needsHumanReview, true)
    assert.ok(!validateRecognitionQuality(view, source).issues.some(i => i.code === 'INVALID_REFERENCE'))
  }
  const existing = { ...task('准备', '实习提纲'), timePointTempIds: [] }
  const retained = parse({ ...base, standaloneTasks: [existing] })
  assert.equal(retained.standaloneTasks[0].tempId, 't')
  assert.equal(retained.standaloneTasks[0].selected, false)
  for (const prefix of ['不要', '如果收到提醒；', '示例：', '老师说：', '无需办理；', '仅限参加者；']) {
    assert.deepEqual(parse(base, prefix + phrase + '。').standaloneTasks, [])
  }
  for (const bad of [{ evidence: [] }, { sourceSummary: { ...base.sourceSummary, requiresAction: false } },
    { sourceSummary: { ...base.sourceSummary, actionReason: '无需办理' } }, { evidence: [evidence('e', '实习提纲')] },
    { standaloneTasks: [task('提交', '实习提纲')] }]) assert.deepEqual(parse({ ...base, ...bad }).standaloneTasks, [])
})

test('a pending reviewer schedule and a direct preparation instruction have separate verbatim sources', () => {
  const article = '学院近日将审核实习报告，具体日期待通知'
  const ask = '请同学们先准备好实习报告'
  const source = article + '；' + ask + '。'
  const raw = {
    schemaVersion: '2.0', projectMatch: { decision: 'standalone_task' },
    sourceSummary: { notificationType: 'information_only', requiresAction: true, actionReason: '明确写有' + ask },
  }
  const result = normalizeRecognitionResult(raw, source, ref)
  for (const current of [result, normalizeRecognitionResult(result, source, ref)]) {
    assert.deepEqual(current.evidence.map(e => e.quote), [ask, article])
    assert.ok(current.evidence.every(e => source.includes(e.quote)))
    assert.deepEqual(current.standaloneTasks.map(t => t.title), ['准备实习报告'])
    assert.equal(current.standaloneTasks[0].selected, false)
    assert.deepEqual(current.standaloneTasks[0].timePointTempIds, [])
    assert.equal(current.materials[0].name, '实习报告')
    assert.equal(current.materials[0].selected, false)
    assert.equal(current.timePoints[0].normalizedValue, null)
    assert.equal(current.timePoints[0].needsConfirmation, true)
    assert.equal(current.events[0].selected, false)
    assert.equal(current.events[0].startTimePointTempId, current.timePoints[0].tempId)
    assert.equal(current.ambiguities.length, 1)
    assert.equal(current.ambiguities[0].field, '审核时间')
    assert.match(current.ambiguities[0].message, /学院.*近日.*审核实习报告.*没有给出个人准备截止时间/u)
    assert.ok(!validateRecognitionQuality(current, source).issues.some(i => i.severity === 'error'))
  }
  for (const wrong of [article.replace('报告', '提纲'), article.replace('审核', '不审核'), '取消' + article,
    article.replace('近日', '明天'), article + '，仅供参考']) {
    const response = normalizeRecognitionResult(raw, wrong + '；' + ask + '。', ref)
    assert.deepEqual(response.events, [])
    assert.deepEqual(response.standaloneTasks, [])
  }
  assert.deepEqual(normalizeRecognitionResult({ ...raw, evidence: [evidence('review-start', article)] }, source, ref).events, [])
})
