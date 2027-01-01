import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeRecognitionResult } from './recognition.mjs'

function normalize(raw, source) {
  return normalizeRecognitionResult(raw, source, '2027-01-15T00:00:00Z')
}

function base(name) {
  return {
    schemaVersion: '2.0',
    sourceSummary: { sourceType: 'file', notificationType: 'uncertain', requiresAction: true },
    projectMatch: { decision: 'new_project', suggestedProjectTitle: name },
    projectSuggestion: { title: { value: name, evidenceIds: ['head'], inferenceLevel: 'strong_inference' } },
  }
}

function registration(name = '场地使用登记', clock = '4月I8日I9:OO') {
  const line = name + '材料须于 ' + clock + ' 前上传'
  const list = '包含预约 表、授权 函'
  const source = '通 知：' + line + '，' + list + '。'
  const raw = {
    ...base(name),
    evidence: [{ id: 'head', quotedText: line }, { id: 'list', quotedText: list }],
    milestones: [{ tempId: 'm', title: '登记', tasks: [{
      tempId: 't', title: '上传' + name + '材料', actionVerb: '上传', actionObject: name + '材料',
      timePointTempIds: ['p'], materialTempIds: ['a', 'b'], inferenceLevel: 'explicit', evidenceIds: ['head', 'list'],
    }] }],
    materials: ['预约表', '授权函'].map((name, i) => ({
      tempId: ['a', 'b'][i], name, relatedTaskTempIds: ['t'], evidenceIds: ['list'],
    })),
    timePoints: [{ tempId: 'p', type: 'submission_deadline', rawText: clock, normalizedValue: null,
      needsConfirmation: true, relatedTaskTempIds: ['t'], evidenceIds: ['head'] }],
  }
  return { raw, source }
}

function schedule(title = '纪录片两项安排', lastDay = '21') {
  const steps = ['09', lastDay].map((day, i) => ({
    id: 'step-' + i, day, date: '3月' + Number(day) + '日', object: ['脚本', '样片'][i],
  }))
  const lines = steps.map(s => ({ id: s.id, quotedText: s.date + '提交' + s.object }))
  const source = title + '：' + lines.map(line => line.quotedText).join('，') + '。'
  const raw = {
    ...base(title),
    evidence: [{ id: 'head', quotedText: title }, ...lines],
    milestones: steps.map(s => ({ tempId: 'm-' + s.id, title: s.object, tasks: [{
      tempId: s.id, title: '提交' + s.object, actionVerb: '提交', actionObject: s.object,
      timePointTempIds: ['p-' + s.id], inferenceLevel: 'explicit', evidenceIds: [s.id],
    }] })),
    timePoints: steps.map(s => ({
      tempId: 'p-' + s.id, type: 'submission_deadline', rawText: s.date, precision: 'date_only',
      normalizedValue: '2027-03-' + s.day, relatedTaskTempIds: [s.id], evidenceIds: [s.id],
    })),
  }
  return { raw, source }
}

function inferredSchedule(title = '版画展2项任务', lastDay = '21') {
  const { raw } = schedule(title, lastDay)
  const actions = [['确定', '定', '展出主题'], ['提交', '交', '作品清单']]
  for (const [index, stage] of raw.milestones.entries()) {
    const task = stage.tasks[0]
    const [actionVerb, short, actionObject] = actions[index]
    stage.title = actionObject
    Object.assign(task, { title: actionVerb + actionObject, actionVerb, actionObject, inferenceLevel: 'strong_inference', selected: false })
    raw.evidence[index + 1].quotedText = raw.timePoints[index].rawText + short + actionObject
  }
  raw.milestones[1].tasks[0].dependencyTempIds = ['step-0']
  const source = title + '：' + raw.evidence.slice(1).map(e => e.quotedText).join('；') + '。'
  return { raw, source }
}

test('a noisy single upload stays one action with all materials and an unresolved clock', () => {
  const { raw, source } = registration()
  const result = normalize(raw, source)
  assert.equal(result.projectMatch.decision, 'standalone_task')
  assert.equal(result.quality.needsHumanReview, true)
  assert.deepEqual(result.milestones[0].tasks[0].materialTempIds, ['a', 'b'])
  assert.deepEqual(result.materials.map(m => m.name), ['预约表', '授权函'])
  assert.equal(result.timePoints[0].normalizedValue, null)
  assert.equal(result.timePoints[0].needsConfirmation, true)
  assert.equal(result.timePoints[0].selected, false)
  assert.deepEqual(result.evidence.map(e => e.quote), raw.evidence.map(e => e.quotedText))
  assert.deepEqual(normalize(result, source), result)
})

test('a contest, extra instruction, clear date, or unsupported material cannot strip project scope', () => {
  const extra = registration()
  extra.source += '随后领取回执。'
  const named = registration()
  named.raw.projectSuggestion.title.inferenceLevel = 'explicit'
  const missing = registration()
  missing.raw.materials[0].evidenceIds = ['head']
  for (const { raw, source } of [registration('竞赛选手登记'), extra, registration('4月18日19:00'), missing, named]) {
    assert.equal(normalize(raw, source).projectMatch.decision, 'new_project')
  }
})

test('replace only an inferred count heading backed by individually dated stages', () => {
  const { raw, source } = schedule()
  const result = normalize(raw, source)
  assert.equal(result.projectMatch.suggestedProjectTitle, '纪录片工作计划')
  assert.equal(result.projectSuggestion.title.value, '纪录片工作计划')
  assert.equal(result.projectSuggestion.title.inferenceLevel, 'strong_inference')
  assert.deepEqual(result.projectSuggestion.title.evidenceIds, ['head'])
  assert.equal(result.evidence[0].quote, '纪录片两项安排')
  assert.deepEqual(normalize(result, source), result)
})

test('dated action clauses can support a suggested heading while entirely unselected', () => {
  for (const [heading, name] of [['版画展2项任务', '版画展工作计划'], ['策展工作两件事', '策展工作计划']]) {
    const { raw, source } = inferredSchedule(heading)
    const result = normalize(raw, source)
    assert.equal(result.projectMatch.suggestedProjectTitle, name)
    assert.equal(result.projectSuggestion.title.value, name)
    assert.equal(result.projectSuggestion.title.inferenceLevel, 'strong_inference')
    assert.ok(result.milestones.every(m => !m.tasks[0].selected && m.tasks[0].inferenceLevel === 'strong_inference'))
    assert.deepEqual(result.milestones[1].tasks[0].dependencyTempIds, ['step-0'])
    // A control with an explicit heading bypasses title inference.
    const control = structuredClone(raw)
    control.projectSuggestion.title.inferenceLevel = 'explicit'
    const original = normalize(control, source)
    assert.equal(original.projectSuggestion.title.value, heading)
    for (const field of ['milestones', 'timePoints', 'evidence', 'quality']) assert.deepEqual(result[field], original[field])
    assert.deepEqual(normalize(result, source), result)
  }
})

test('require separate days, complete supported actions, and no conditions or corrections', () => {
  const sameDay = inferredSchedule(undefined, '09')
  const afternoon = sameDay.raw.timePoints[1]
  const quote = sameDay.raw.evidence[2]
  sameDay.source = sameDay.source.replace(quote.quotedText, quote.quotedText.replace('日', '日15:00'))
  quote.quotedText = quote.quotedText.replace('日', '日15:00')
  afternoon.rawText += '15:00'
  afternoon.normalizedValue += 'T15:00:00+08:00'
  afternoon.precision = 'exact'
  const wrongAction = inferredSchedule()
  Object.assign(wrongAction.raw.milestones[0].tasks[0], { title: '下载展出主题', actionVerb: '下载' })
  const crossRef = inferredSchedule()
  crossRef.raw.milestones[0].tasks[0].evidenceIds = ['step-1']
  const optional = inferredSchedule()
  optional.raw.milestones[1].tasks[0].inferenceLevel = 'optional_suggestion'
  const extra = inferredSchedule()
  extra.source += '仅限入围者执行。'
  const correction = inferredSchedule()
  correction.source += '第二项时间更正为4月20日。'
  const weak = inferredSchedule()
  weak.raw.evidence[1].quotedText = '展出主题'
  for (const { raw, source } of [wrongAction, crossRef, optional, extra, correction, weak,
    sameDay, inferredSchedule('仅限入选者两项任务'), inferredSchedule('更正通知两件事')]) {
    const result = normalize(raw, source)
    assert.equal(result.projectMatch.suggestedProjectTitle, raw.projectMatch.suggestedProjectTitle, source)
    assert.equal(result.projectSuggestion.title.value, raw.projectSuggestion.title.value, source)
  }
})

test('leave explicit names, incomplete schedules, shared dates, weak quotes and existing matches untouched', () => {
  const explicit = schedule()
  explicit.raw.projectSuggestion.title.inferenceLevel = 'explicit'
  const weak = schedule()
  weak.raw.projectSuggestion.title.evidenceIds = ['step-0']
  for (const { raw, source } of [explicit, weak, schedule('纪录片三件事'), schedule(undefined, '09'), schedule('本周两项安排'), schedule('假期有两项安排')]) {
    assert.equal(normalize(raw, source).projectSuggestion.title.value, raw.projectSuggestion.title.value)
  }
  for (const { raw, source } of [registration(), schedule()]) {
    raw.projectMatch.decision = 'existing_project'
    raw.projectMatch.matchedProjectId = 'current'
    const result = normalize(raw, source)
    assert.equal(result.projectMatch.decision, 'existing_project')
    assert.equal(result.projectMatch.matchedProjectId, 'current')
    assert.equal(result.projectSuggestion.title.value, raw.projectSuggestion.title.value)
  }
})
