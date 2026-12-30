import assert from 'node:assert/strict'
import test from 'node:test'
import { guardQuotedTime } from './quoted-time.mjs'

const change = '申请截止由5月19日提前至5月16日12:30'
const relative = '听完后第二天中午前提交笔记'

function point(tempId, rawText, normalizedValue) {
  return { tempId, rawText, normalizedValue, type: 'submission_deadline', evidenceIds: ['line'],
    selected: true, needsConfirmation: false, relatedTaskTempIds: ['report'] }
}
function makeChange(quote = change) {
  const prior = point('old', '原5月19日', '2027-05-19')
  const current = point('new', '5月16日12:30', '2027-05-16T12:30:00+08:00')
  return { source: quote, evidence: new Map([['line', { id: 'line', quote }]]),
    points: [current, prior], conflicts: [{ entityTempIds: ['old', 'new'], evidenceIds: ['line'] }], ambiguities: [] }
}

test('re-ground an annotated old date by the text of the change, even if the new date is earlier', () => {
  for (const raw of ['原5月19日', '5月19日（原截止）']) {
    const input = makeChange()
    const [current, prior] = input.points
    prior.rawText = raw
    const untouched = structuredClone(current)
    guardQuotedTime(input)
    assert.equal(prior.rawText, '5月19日')
    assert.equal(prior.normalizedValue, '2027-05-19')
    assert.ok(prior.needsConfirmation && !prior.selected)
    assert.deepEqual(current, untouched)
  }
})

test('leave disputed dates, unrelated tasks and unsupported changes intact', () => {
  for (const edit of [
    i => { i.points[1].rawText = '原5月18日' },
    i => { i.points[1].rawText = '新5月19日' },
    i => { i.points[1].normalizedValue = '2027-05-18' },
    i => { i.points[1].relatedTaskTempIds = ['other'] },
    i => { i.points[0].normalizedValue = '2027-05-16T13:30:00+08:00' },
    i => { i.points[0].evidenceIds = ['other'] },
    i => { i.source += i.source },
    i => { i.source = '是否' + i.source + '？' },
    i => { i.source = '申请截止待定' },
  ]) {
    const input = makeChange()
    edit(input)
    const snapshot = structuredClone(input)
    guardQuotedTime(input)
    assert.deepEqual(input, snapshot)
  }
  for (const line of ['是否' + change, change + '或5月17日', change.replace('提前至', '不改为')]) {
    const input = makeChange(line)
    guardQuotedTime(input)
    assert.equal(input.points[1].rawText, '原5月19日')
  }
})

function makeFollowup(quote = relative) {
  const start = { ...point('opening', '6月8日晚', '2027-06-08T22:00:00+08:00'), type: 'event_start', evidenceIds: [] }
  const due = point('notes', '第二天中午前', '2027-06-09T12:00:00+08:00')
  return { source: '6月8日晚开始。' + quote, points: [start, due],
    evidence: new Map([['line', { id: 'line', quote }]]), ambiguities: [], conflicts: [] }
}
test('an activity start does not anchor a next-day deadline following completion', () => {
  for (const quote of [relative, '培训结束后的第二天中午前提交笔记']) {
    const input = makeFollowup(quote)
    const [start, due] = input.points
    const oldStart = structuredClone(start)
    guardQuotedTime(input)
    guardQuotedTime(input)
    assert.deepEqual(start, oldStart)
    assert.equal(due.normalizedValue, null)
    assert.equal(due.rawText, quote.replace('提交笔记', ''))
    assert.equal(due.precision, 'relative')
    assert.ok(due.needsConfirmation && !due.selected)
    assert.equal(input.ambiguities.length, 1)
    assert.deepEqual(input.ambiguities[0].evidenceIds, ['line'])
    assert.ok(input.ambiguities[0].message.includes(due.rawText))
  }
})

test('do not alter an anchored deadline, another action or an unverified quote', () => {
  for (const edit of [
    i => { i.points.push({ ...i.points[0], type: 'event_end', tempId: 'end' }) },
    i => { i.points[1].rawText = '次日上午' },
    i => { i.points[1].evidenceIds = [] },
    i => { i.source = '第二天中午前提交笔记' },
    i => { i.source += '，即6月9日中午' },
    i => { i.source = '不必' + relative },
  ]) {
    const input = makeFollowup()
    edit(input)
    const snapshot = structuredClone(input)
    guardQuotedTime(input)
    assert.deepEqual(input, snapshot)
  }
  for (const quote of ['开课后第二天中午前交笔记', relative + '，即6月9日中午', '无需' + relative]) {
    const input = makeFollowup(quote)
    guardQuotedTime(input)
    assert.equal(input.points[1].selected, true)
  }
})
