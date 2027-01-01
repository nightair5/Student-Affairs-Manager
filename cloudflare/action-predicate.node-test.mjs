import assert from 'node:assert/strict'
import test from 'node:test'
import { refinePredicate } from './action-predicate.mjs'
import { normalizeRecognitionResult } from './recognition.mjs'

function task(actionVerb, actionObject, extra) {
  return Object.freeze({
    actionVerb, actionObject, title: actionVerb + actionObject, selected: true,
    inferenceLevel: 'explicit', evidenceIds: Object.freeze(['e1']), ...extra,
  })
}

for (const [verb, object, quote, nextVerb, nextObject = object] of [
  ['读完', '文献导读第二节', '请把文献导读第二节看完。', '看完'],
  ['看完', '实训手册', '本周内读完实训手册！', '读完'],
  ['阅读完', '报名须知第七页', '将报名须知第七页看完哈', '看完'],
  ['办好', '入馆手续', '周三前办好入馆手续。', '办理'],
  ['办理完', '社团登记', '请将社团登记办理完', '办理'],
  ['完成', '离校清单的核对', '请在今天完成离校清单的核对。', '核对', '离校清单'],
  ['进行', '入学问卷的填写', '进行入学问卷的填写', '填写', '入学问卷'],
  ['做好', '实习资料的整理', '请做好实习资料的整理', '整理', '实习资料'],
  ['完成', '报名信息核实', '请完成报名信息核实。', '核实', '报名信息'],
  ['进行', '线上身份的核验', '进行线上身份的核验', '核验', '线上身份'],
  ['完成', '领票资格确认', '新生须完成领票资格确认，其他同学不必操作。', '确认', '领票资格'],
]) {
  test('preserves a single attested operation: ' + quote, () => {
    const original = task(verb, object)
    const result = refinePredicate(original, Object.freeze([quote]))
    assert.deepEqual(result, { actionVerb: nextVerb, actionObject: nextObject })
    assert.equal(refinePredicate({ ...original, ...result }, [quote]), null)
  })
}

for (const [note, verb, object, quotes, extra] of [
  ['no evidence', '办好', '登记手续', []],
  ['already exact', '读完', '阅读手册', ['读完阅读手册']],
  ['another object', '读完', '阅读手册', ['看完实验手册']],
  ['non-text', '读完', '纪录片', ['看完纪录片']],
  ['split quotes', '读完', '考核资料', ['考核资料', '请把文件看完']],
  ['ambiguous modalities', '办好', '登记手续', ['如需参观，请办好登记手续']],
  ['negation', '办好', '登记手续', ['千万别办好登记手续']],
  ['conflicting evidence', '办好', '登记手续', ['办好登记手续', '登记手续暂停办理']],
  ['multiple operations', '办好', '登记手续', ['请签字并办好登记手续']],
  ['other actor', '完成', '导师签字', ['完成导师签字']],
  ['delegated', '完成', '会员身份核验', ['由工作人员负责完成会员身份核验']],
  ['negated check', '完成', '人数确认', ['无需完成人数确认']],
  ['retracted', '完成', '班次核对', ['应完成班次核对，此要求取消']],
  ['contested', '完成', '地址确认', ['须完成地址确认', '地址已过期']],
  ['nominal mention only', '完成', '居民身份核验', ['居民身份核验窗口在大厅']],
  ['different action', '准备', '活动档案', ['请准备活动档案']],
  ['delivery vs application', '提交', '住宿申请材料', ['申请截止前提交住宿申请材料']],
  ['different scope', '完成', '证明的提交', ['完成证明的提交申请']],
  ['alternative forms', '完成', '合同或附件的提交', ['完成合同或附件的提交']],
  ['optional', '办好', '登记手续', ['办好登记手续'], { inferenceLevel: 'optional_suggestion' }],
  ['inferred', '办好', '登记手续', ['办好登记手续'], { inferenceLevel: 'strong_inference' }],
  ['unselected', '办好', '登记手续', ['办好登记手续'], { selected: false }],
]) {
  test('leaves unchanged: ' + note, () => {
    assert.equal(refinePredicate(task(verb, object, extra), quotes), null)
  })
}

function procedure(object, quote, { source = quote, selected = true, conflicts = [] } = {}) {
  const original = task('办理', object, { tempId: 'work', selected, timePointTempIds: ['due'] })
  return normalizeRecognitionResult({
    schemaVersion: '2.0', sourceSummary: { requiresAction: true }, conflicts,
    projectMatch: { decision: 'standalone_task' },
    standaloneTasks: [original], evidence: [{ id: 'e1', quotedText: quote }],
    timePoints: [{ tempId: 'due', rawText: '6月2日15:00', normalizedValue: '2027-06-02T15:00:00+08:00',
      type: 'task_deadline', precision: 'exact', relatedTaskTempIds: ['work'], evidenceIds: ['e1'] }],
  }, source, '2027-05-01T08:00:00Z')
}

test('a cited signature or closing verification window keeps the actor and requires review', () => {
  for (const [name, quote, selected] of [
    ['指导老师签字', '指导老师签字须于6月2日15:00前办好', true],
    ['新生在线身份核验', '新生的在线身份核验入口将于6月2日15:00关闭，逾期视为放弃。', false],
    ['学员现场身份核验', '学员现场身份核验通道于6月2日15:00关闭，超时自动失效。', true],
  ]) {
    const raw = procedure(name, quote, { selected })
    for (const r of [raw, normalizeRecognitionResult(raw, quote)]) {
      const [t] = r.standaloneTasks
      assert.equal(t.title, '完成' + name)
      assert.equal(t.actionVerb, '完成')
      assert.equal(t.actionObject, name)
      assert.equal(t.selected, false)
      assert.equal(t.inferenceLevel, name.endsWith('签字') ? 'explicit' : 'strong_inference')
      assert.equal(t.userConfirmationRequired, true)
      assert.deepEqual(t.timePointTempIds, ['due'])
      assert.deepEqual(t.evidenceIds, ['e1'])
      assert.equal(r.evidence[0].quote, quote)
    }
  }
})

test('a named signature keeps the original collection form and deadline across normalization', () => {
  const first = '领取场地申请表', second = '负责人签字应在6月2日15:00前办妥'
  const source = first + '，' + second + '。'
  const ready = normalizeRecognitionResult({
    schemaVersion: '2.0', sourceSummary: { requiresAction: true }, projectMatch: { decision: 'standalone_task' },
    standaloneTasks: [task('领取', '场地申请表', { tempId: 'collect' }),
      task('办理', '负责人签字', { tempId: 'sign', evidenceIds: ['e2'], timePointTempIds: ['due'] })],
    evidence: [{ id: 'e1', quotedText: first }, { id: 'e2', quotedText: second }],
    timePoints: [{ tempId: 'due', type: 'task_deadline', rawText: '6月2日15:00', normalizedValue: '2027-06-02T15:00:00+08:00',
      precision: 'exact', relatedTaskTempIds: ['sign'], evidenceIds: ['e2'] }],
  }, source, '2027-05-01T08:00:00Z')
  for (const r of [ready, normalizeRecognitionResult(ready, source)]) {
    const [collect, sign] = r.standaloneTasks
    assert.equal(sign.title, '完成负责人签字')
    assert.equal(sign.selected, false)
    assert.equal(r.materials.length, 1)
    assert.equal(r.materials[0].name, '场地申请表')
    assert.deepEqual(collect.materialTempIds, [r.materials[0].tempId])
    assert.deepEqual(r.materials[0].relatedTaskTempIds, [collect.tempId])
    assert.deepEqual(r.timePoints[0].relatedTaskTempIds, [sign.tempId])
  }
})

test('do not infer personal action from a location, another actor or a withdrawn notice', () => {
  const sign = '辅导员签字要在6月2日15:00前办'
  for (const [object, quote, options] of [
    ['学生线上身份核验', '学生线上身份核验窗口在服务大厅。'],
    ['学生线上身份核验', '学生线上身份核验入口于6月2日15:00关闭。'],
    ['教师线上身份核验', '学生线上身份核验入口于6月2日15:00关闭，逾期视为放弃。'],
    ['辅导员签字', sign, { source: '由工作人员代办，' + sign }],
    ['辅导员签字', sign, { source: sign + '。签字要求取消。' }],
    ['辅导员签字', sign, { conflicts: [{ field: '签字', message: '签字要求冲突' }] }],
  ]) assert.equal(procedure(object, quote, options).standaloneTasks[0].actionVerb, '办理')
})

function filing(extra = '', { required = true, linked = true, another = false, raw = '6月2日15:00' } = {}) {
  const list = '住宿补贴申请所需材料为学生证、在读证明'
  const close = '申请受理至6月2日15:00'
  const due = { tempId: 'when', rawText: raw, normalizedValue: '2027-06-02T15:00:00+08:00',
    type: 'registration_deadline', precision: 'exact', relatedTaskTempIds: ['work'], evidenceIds: ['end'] }
  const name = '住宿补贴申请'
  const result = normalizeRecognitionResult({
    schemaVersion: '2.0', sourceSummary: { requiresAction: true }, projectMatch: { decision: 'standalone_task' },
    standaloneTasks: [task('完成', name, { tempId: 'work', timePointTempIds: ['when'], materialTempIds: ['a', 'b'],
      inferenceLevel: 'strong_inference', selected: false, evidenceIds: linked ? ['list', 'end'] : ['list'] })],
    materials: ['学生证', '在读证明'].map((n, i) => ({ name: n, tempId: i ? 'b' : 'a', required,
      relatedTaskTempIds: ['work'], evidenceIds: ['list'] })),
    timePoints: another ? [due, { ...due, tempId: 'other' }] : [due],
    evidence: [{ id: 'list', quotedText: list }, { id: 'end', quotedText: close }],
  }, list + '。' + close + '。' + extra, '2027-05-01T08:00:00Z')
  return result.timePoints[0]
}

test('a single application intake window with a cited materials list describes a filing', () => {
  const p = filing()
  assert.equal(p.type, 'submission_deadline')
  assert.equal(p.selected, false)
  assert.equal(p.normalizedValue, '2027-06-02T15:00:00+08:00')
  assert.deepEqual(p.relatedTaskTempIds, ['work'])
})

test('registration, separate delivery, review, incomplete evidence or competing times block relabeling', () => {
  for (const tail of ['另行报名。', '纸质材料请于次日提交。', '学院审核将在周五结束。', '申请要求已取消。']) {
    assert.equal(filing(tail).type, 'registration_deadline')
  }
  for (const opts of [{ required: false }, { linked: false }, { another: true }, { raw: '6月3日' }]) {
    assert.equal(filing('', opts).type, 'registration_deadline')
  }
})

function inferredIntake({ source, close = '申请受理至6月2日15:00', list, citation = 'docs',
  backLink = true, conflicts = [], inferenceLevel = 'strong_inference' } = {}) {
  const name = '助研岗位申请'
  const docs = list || name + '材料包括简历和成绩单'
  const text = source || docs + '。' + close + '。'
  const proposal = task('提交', name + '材料（简历和成绩单）', { title: '提交' + name + '材料',
    tempId: 'apply', selected: false, inferenceLevel, description: '材料包括简历和成绩单。',
    materialTempIds: ['a', 'b'], timePointTempIds: ['when'], evidenceIds: ['docs', 'close'] })
  return normalizeRecognitionResult({
    schemaVersion: '2.0', sourceSummary: { requiresAction: true }, conflicts,
    projectMatch: { decision: 'standalone_task' }, standaloneTasks: [proposal],
    materials: ['简历', '成绩单'].map((n, i) => ({ name: n, tempId: i ? 'b' : 'a', required: true,
      relatedTaskTempIds: backLink ? ['apply'] : [], evidenceIds: [citation] })),
    timePoints: [{ tempId: 'when', type: 'submission_deadline', rawText: '6月2日15:00',
      normalizedValue: '2027-06-02T15:00:00+08:00', precision: 'exact', relatedTaskTempIds: ['apply'], evidenceIds: ['close'] }],
    evidence: [{ id: 'docs', quotedText: docs }, { id: 'close', quotedText: close }],
  }, text, '2027-05-01T08:00:00Z')
}

test('an inferred application stays unchecked and keeps its documents and intake deadline', () => {
  for (const options of [{}, { list: '简历和成绩单均须提供', close: '助研岗位申请截止6月2日15:00' }]) {
    const r = inferredIntake(options)
    assert.equal(r.standaloneTasks.length, 1)
    const [item] = r.standaloneTasks
    assert.equal(item.title, '完成助研岗位申请')
    assert.equal(item.actionObject, '助研岗位申请')
    assert.equal(item.actionVerb, '完成')
    assert.equal(item.inferenceLevel, 'strong_inference')
    assert.equal(item.selected, false)
    assert.equal(item.userConfirmationRequired, true)
    assert.equal(item.description, '材料包括简历和成绩单。')
    assert.deepEqual(item.materialTempIds, ['a', 'b'])
    assert.deepEqual(item.timePointTempIds, ['when'])
    assert.deepEqual(item.evidenceIds, ['docs', 'close'])
    assert.equal(r.timePoints[0].type, 'submission_deadline')
    assert.deepEqual(r.timePoints[0].relatedTaskTempIds, ['apply'])
    for (const m of r.materials) assert.deepEqual(m.relatedTaskTempIds, ['apply'])
  }
})

test('a hand-in instruction, incomplete links or non-application timing retain the original action', () => {
  const body = '助研岗位申请材料包括简历和成绩单。申请受理至6月2日15:00。'
  for (const options of [
    { source: body + '请另行报送材料。' }, { source: body + '请提交纸质材料。' },
    { list: '助研岗位申请材料包括简历和成绩单并须上传' },
    { list: '助研岗位申请材料包括简历和成绩单并须报送' },
    { list: '助研岗位申请材料包括简历和成绩单，非毕业生无需申请' },
    { citation: 'close' }, { backLink: false }, { inferenceLevel: 'optional_suggestion' },
    { close: '材料截止6月2日15:00' }, { close: '报名截止6月2日15:00' },
    { close: '培训申请截止6月2日15:00' }, { close: '办理期限6月2日15:00' },
    { conflicts: [{ field: '截止', message: '申请截止存在冲突' }] },
  ]) {
    const [item] = inferredIntake(options).standaloneTasks
    assert.equal(item.actionVerb, '提交', JSON.stringify(options))
    assert.equal(item.selected, false)
  }
})

function uncheckedConfirmation(quote, source = quote, conflicts = []) {
  const original = task('完成', '入场资格确认', { tempId: 't', title: '入围选手完成入场资格确认',
    selected: false, description: quote })
  return normalizeRecognitionResult({
    schemaVersion: '2.0', sourceSummary: { requiresAction: true }, conflicts,
    projectMatch: { decision: 'standalone_task' }, standaloneTasks: [original],
    evidence: [{ id: 'e1', quotedText: quote }],
    ambiguities: [{ id: 'question', field: '适用对象', message: '请核对入围资格', evidenceIds: ['e1'] }],
  }, source, '2027-05-01T08:00:00Z')
}

test('an explicit unchecked confirmation keeps eligibility, exemption and original wording', () => {
  const quote = '入围选手须完成入场资格确认，未入围同学无需操作。'
  const result = uncheckedConfirmation(quote)
  for (const r of [result, normalizeRecognitionResult(result, quote)]) {
    const [item] = r.standaloneTasks
    assert.equal(item.title, '入围选手完成入场资格确认')
    assert.equal(item.actionVerb, '确认')
    assert.equal(item.actionObject, '入场资格')
    assert.equal(item.description, quote)
    assert.equal(item.inferenceLevel, 'explicit')
    assert.equal(item.selected, false)
    assert.equal(r.evidence[0].quote, quote)
    assert.equal(r.ambiguities[0].field, '适用对象')
  }
})

test('a quoted fragment cannot lift a confirmation from a denial, correction or another actor', () => {
  const q = '入围选手须完成入场资格确认'
  for (const args of [
    ['无需完成入场资格确认'], ['工作人员须完成入场资格确认'], ['申请人完成入场资格确认'],
    ['请完成身份确认'], ['入场资格确认窗口在大厅'], ['代为完成入场资格确认'],
    [q, q + '，此要求取消。'], [q, q, [{ field: '资格', message: '条件冲突' }]],
  ]) {
    const [item] = uncheckedConfirmation(...args).standaloneTasks
    assert.equal(item.actionVerb, '完成', JSON.stringify(args))
    assert.equal(item.selected, false)
  }
})

test('malformed inputs do not produce a predicate', () => {
  for (const pair of [[null, []], [task('办好', ''), ['办好']], [task('办好', '登记手续'), [null]], [{}, undefined]]) {
    assert.equal(refinePredicate(...pair), null)
  }
})
