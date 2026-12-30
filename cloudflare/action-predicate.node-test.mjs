import assert from 'node:assert/strict'
import test from 'node:test'
import { refinePredicate } from './action-predicate.mjs'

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

test('malformed inputs do not produce a predicate', () => {
  for (const pair of [[null, []], [task('办好', ''), ['办好']], [task('办好', '登记手续'), [null]], [{}, undefined]]) {
    assert.equal(refinePredicate(...pair), null)
  }
})
