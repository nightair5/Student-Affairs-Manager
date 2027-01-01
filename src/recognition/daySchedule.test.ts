import { describe, expect, it } from 'vitest'
import type { ExtractionDraft } from '../types'
import { buildLocalRecognition, recognitionToLegacySuggestions } from './pipeline'
import { applyDaySchedule, daySchedule, previewDaySchedule, reviewTimeReasons } from './daySchedule'
import { updateReviewItem } from './reviewEdits'
import { reviewPlanInput, setTaskSelection } from './reviewState'
import { tasksOf } from './reviewSelection'

const notice = '14号一天三步：8:40拿审批单，11:30前找导师签字，17:20前传扫描版。'
const now = '2026-02-01T04:30:00.000Z'
const edited = '2026-02-03T11:30:00.000Z'
const month = '2026-04'

function prepare(content = notice, timezone = 'Asia/Shanghai') {
  const recognitionResult = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名日程', timezone, referenceTime: new Date(now), projects: [],
  })
  const items = recognitionToLegacySuggestions(recognitionResult).map(suggestion => ({
    id: 'item-' + suggestion.id, suggestion, selected: true, status: '待确认' as const, updatedAt: now,
  }))
  const draft: ExtractionDraft = {
    id: 'test-schedule', sourceId: 'schedule', createdAt: now, updatedAt: now, status: '待确认',
    workflowStatus: 'needs_review', items, recognitionResult,
  }
  return draft
}

it('hides resolved month warnings while retaining other open issues and the original review record', () => {
  const draft = prepare()
  const original = draft.recognitionResult!
  original.quality.reviewReasons.push('项目归属不确定')
  const before = [...original.quality.reviewReasons]
  expect(reviewTimeReasons(original, original.timePoints)).toEqual(before)
  const resolved = applyDaySchedule(draft, notice, month, edited).draft.recognitionResult!
  expect(reviewTimeReasons(resolved, resolved.timePoints)).toEqual(['项目归属不确定'])
  expect(resolved.quality.reviewReasons).toEqual(before)
  expect(reviewTimeReasons(original, [original.timePoints[1]])).toEqual(before)
  const unrelated = { ...original.timePoints[0], evidenceIds: [] }
  expect(reviewTimeReasons(resolved, [unrelated])).toEqual(['存在模糊日期或时间', '项目归属不确定'])
  expect(reviewTimeReasons({ ...resolved, modelName: 'mock' }, resolved.timePoints)).toEqual(before)
})

function blocked(draft: ExtractionDraft, text: string, value: string) {
  const original = structuredClone(draft)
  const preview = previewDaySchedule(draft, text, value)
  expect(preview.items).toEqual([])
  expect(preview.error).toBeTruthy()
  const changed = applyDaySchedule(draft, text, value, edited)
  expect(changed.draft).toBe(draft)
  expect(changed.error).toBeTruthy()
  expect(changed.feedback).toBeUndefined()
  expect(draft).toEqual(original)
}

describe('reviewing one month on an evidence-linked cloud schedule', () => {
  const text = '16日安排：9:15领取登记表，14:20前提交回执。'

  function cloud(content = text) {
    const draft = prepare(content)
    const result = draft.recognitionResult!
    result.modelName = 'deepseek-v4-flash'
    const [first, second] = tasksOf(result)
    second.dependencyTempIds = [first.tempId]
    result.ambiguities = result.timePoints.map((point, index) => {
      point.confidence = 0.9
      point.evidenceIds = index ? [second.evidenceIds[0], first.evidenceIds[0]] : [first.evidenceIds[0]]
      const quote = result.evidence.find(ref => ref.id === point.evidenceIds[0])!.quote
      point.rawText = index ? quote : quote.split('：')[1]
      return {
        id: 'date-' + index, field: index ? '日程日期' : '日期', options: [], evidenceIds: [...point.evidenceIds],
        message: '原文只写了“16日”，请核对“' + point.rawText + '”对应的月份。',
      }
    })
    return draft
  }

  it('previews source order, edits pending dates only, and leaves final confirmation to the user', () => {
    const draft = cloud()
    const channel = '提交渠道未说明。'
    draft.recognitionResult!.quality.reviewReasons = ['“16日”未写月份，按参考时间归一为2026-02-16，需确认。', channel]
    draft.recognitionResult!.timePoints.reverse()
    expect(reviewTimeReasons(draft.recognitionResult!, draft.recognitionResult!.timePoints))
      .toEqual(['原文只写了“16日”，请核对年月。', channel])
    const original = structuredClone(draft)
    const deadlines = ['2026-04-16T09:15', '2026-04-16T14:20']
    expect(daySchedule(draft, text)?.day).toBe(16)
    expect(previewDaySchedule(draft, text, month).items.map(row => row.deadline)).toEqual(deadlines)
    const { draft: next, error, feedback } = applyDaySchedule(draft, text, month, edited)
    expect(error).toBe('')
    expect(draft).toEqual(original)
    expect(next.items.map(item => item.suggestion.deadline)).toEqual(deadlines)
    expect(next.items.every(item => item.selected && item.status === '待确认' && item.history?.length === 1)).toBe(true)
    expect(next.recognitionResult!.evidence).toEqual(original.recognitionResult!.evidence)
    expect(next.recognitionResult!.materials).toEqual(original.recognitionResult!.materials)
    expect(reviewTimeReasons(next.recognitionResult!, next.recognitionResult!.timePoints)).toEqual([channel])
    expect(next.recognitionResult!.quality.reviewReasons).toEqual(original.recognitionResult!.quality.reviewReasons)
    expect(feedback?.correctedKind).toContain(month)
    expect(reviewPlanInput(next, []).error).toBe('')
    blocked(next, text, '2026-05')
  })

  it('rejects competing dates, changed or ambiguous text, swapped clocks and time zones', () => {
    const base = cloud()
    for (const altered of [text + '明天有变。', text + '时区为美东时间。', text.replace('安排', '仅限入围者'),
      text.replace('16日', '6月16日'), text.replace('9:15', '19:15'), text.replace('提交回执', '提交资料')]) {
      blocked(base, altered, month)
    }
    blocked(cloud(text.replace('9:15', '19:15')), text.replace('9:15', '19:15'), month)
    for (const breakGraph of [
      (d: ExtractionDraft) => { d.items[0].selected = false },
      (d: ExtractionDraft) => { d.items[0].status = '已确认' },
      (d: ExtractionDraft) => { d.items[1].status = '已拒绝' },
      (d: ExtractionDraft) => { tasksOf(d.recognitionResult!)[0].selected = false },
      (d: ExtractionDraft) => { tasksOf(d.recognitionResult!)[1].inferenceLevel = 'strong_inference' },
      (d: ExtractionDraft) => { tasksOf(d.recognitionResult!)[1].dependencyTempIds = ['unknown'] },
      (d: ExtractionDraft) => { tasksOf(d.recognitionResult!)[0].dependencyTempIds = [d.items[1].suggestion.id] },
      (d: ExtractionDraft) => { d.recognitionResult!.ambiguities[1].field = '适用条件' },
      (d: ExtractionDraft) => { d.recognitionResult!.ambiguities[1].message = '请核对办理日期' },
      (d: ExtractionDraft) => { d.recognitionResult!.conflicts.push({ id: 'other', type: 'deadline', message: '冲突',
        requiresDecision: true, evidenceIds: [], entityTempIds: [] }) },
      (d: ExtractionDraft) => { d.recognitionResult!.timePoints[1].evidenceIds.pop() },
      (d: ExtractionDraft) => { d.recognitionResult!.timePoints[0].rawText = '9:05' },
      (d: ExtractionDraft) => { d.recognitionResult!.timePoints[0].timezone = 'Asia/Tokyo' },
      (d: ExtractionDraft) => { d.recognitionResult!.timePoints[0].type = 'event_start' },
      (d: ExtractionDraft) => { d.recognitionResult!.timePoints[0].relatedTaskTempIds = [d.items[1].suggestion.id] },
      (d: ExtractionDraft) => { d.recognitionResult!.materials[0].relatedTaskTempIds.push(d.items[1].suggestion.id) },
    ]) {
      const draft = structuredClone(base)
      breakGraph(draft)
      blocked(draft, text, month)
    }
  })
})

describe('apply one reviewed year and month to a local schedule', () => {
  it.each(['Asia/Shanghai', 'America/New_York'])('previews all three clocks and retains evidence in %s', timezone => {
    const draft = prepare(notice, timezone)
    const original = structuredClone(draft)
    const expected = ['2026-04-14T08:40', '2026-04-14T11:30', '2026-04-14T17:20']
    const schedule = daySchedule(draft, notice)
    expect(schedule).toMatchObject({ day: 14, heading: '14号一天三步：', timezone })
    expect(schedule?.items.map(i => i.rawText)).toEqual(['8:40', '11:30前', '17:20前'])
    const preview = previewDaySchedule(draft, notice, month)
    expect(preview.error).toBe('')
    expect(preview.items.map(i => i.deadline)).toEqual(expected)
    expect(reviewPlanInput(draft, []).error).toBeTruthy()
    const { draft: next, feedback, error } = applyDaySchedule(draft, notice, month, edited)
    expect(error).toBe('')
    expect(draft).toEqual(original)
    expect(next.items.map(i => i.suggestion.deadline)).toEqual(expected)
    expect(next.items.every(i => i.status === '待确认' && i.selected && i.history?.length === 1)).toBe(true)
    const result = next.recognitionResult!
    expect(result.evidence).toEqual(original.recognitionResult!.evidence)
    for (const [index, point] of result.timePoints.entries()) {
      expect(point).toEqual({
        ...original.recognitionResult!.timePoints[index], precision: 'exact', normalizedValue: expected[index],
        selected: true, needsConfirmation: false, confidence: 1,
      })
    }
    expect(reviewPlanInput(next, [])).toMatchObject({ error: '', selection: {
      taskOverrides: {}, timePointTempIds: result.timePoints.map(p => p.tempId),
    } })
    expect(feedback).toMatchObject({ draftId: draft.id, action: 'modified', createdAt: edited })
    expect(feedback?.correctedKind).toContain(month)
    expect(feedback?.correctedKind).not.toContain('导师')
    expect(daySchedule(next, notice)).toBeUndefined()
    blocked(next, notice, '2026-05')
  })

  it('respects written periods, leaping dates and optional whitespace', () => {
    const text = '29 日 三步：上午八点半领取审批单，下午两时前找导师签字，晚上七点前上传扫描版。'
    const draft = prepare(text)
    blocked(draft, text, '2026-02')
    expect(previewDaySchedule(draft, text, '2028-02').items.map(i => i.deadline)).toEqual([
      '2028-02-29T08:30', '2028-02-29T14:00', '2028-02-29T19:00',
    ])
  })

  it.each(['', '2026-2', '2026-00', '2026-13', '2026-02-14', '2026-02T00:00', '0000-01'])('rejects invalid month input %s', value => {
    blocked(prepare(), notice, value)
  })

  it.each([
    ['8号安排：2:30领取审批单，4:10前提交报名表。', '2026-03'],
    ['1号安排：1:30领取审批单，4:10前提交报名表。', '2026-11'],
    ['31号安排：8:40领取审批单，11:30前提交报名表。', '2026-04'],
    ['14号安排：8:40领取审批单，24:00前提交报名表。', '2026-04'],
    ['14号安排：8:40领取审批单，25:10前提交报名表。', '2026-04'],
    ['14号安排：8:40领取审批单，11:30:59前提交报名表。', '2026-04'],
    ['14号安排：8:40领取审批单，11:30左右提交报名表。', '2026-04'],
    ['14号安排：8:40领取审批单，11:30前后提交报名表。', '2026-04'],
    ['14号安排：8:40领取审批单，预计11:30提交报名表。', '2026-04'],
    ['14号安排：23:40领取审批单，1:30前提交报名表。', '2026-04'],
  ])('fails the whole preview on a nonexistent, ambiguous or non-day clock in %s', (text, value) => {
    blocked(prepare(text, 'America/New_York'), text, value)
  })

  it('skips hand edits including a cleared correction, without undoing selection', () => {
    const draft = prepare()
    const first = updateReviewItem(draft, draft.items[0].id, { deadline: '2026-06-07T13:08' })
    const both = updateReviewItem(first, draft.items[1].id, { deadline: '2026-08-08T18:00' })
    const cleared = updateReviewItem(both, draft.items[1].id, { deadline: '' })
    const changed = applyDaySchedule(cleared, notice, month, edited)
    expect(changed.error).toBe('')
    expect(changed.draft.items.slice(0, 2)).toEqual(cleared.items.slice(0, 2))
    expect(changed.draft.recognitionResult?.timePoints.slice(0, 2)).toEqual(cleared.recognitionResult?.timePoints.slice(0, 2))
    expect(changed.draft.items[2].suggestion.deadline).toBe('2026-04-14T17:20')
  })

  it.each(['已确认', '已拒绝'] as const)('leaves %s and unselected rows untouched', status => {
    const draft = prepare()
    draft.items[0].status = status
    draft.status = '部分确认'
    draft.workflowStatus = 'partially_confirmed'
    const current = setTaskSelection(draft, draft.items[1].id, false)
    const changed = applyDaySchedule(current, notice, month, edited)
    expect(changed.error).toBe('')
    expect(changed.draft.items.slice(0, 2)).toEqual(current.items.slice(0, 2))
    expect(changed.draft.items[2].suggestion.deadline).toBe('2026-04-14T17:20')
  })

  it.each([
    notice + '\n' + notice, notice + '\n' + notice.replace('14号', '15日'),
    '14号日程：8:40领取审批单。', '14号日程：8:40领取审批单。\n11:30前提交报名表。',
    '14号安排：8:40领取审批单，10月15日11:30前提交报名表。',
    '14号日程：8:40至9:30参加面试，11:30前提交报名表。',
    '10月14日安排：8:40领取审批单，11:30前提交报名表。',
  ])('does not cross a repeated heading, missing scope or another kind of time in %s', text => {
    blocked(prepare(text), text, month)
  })

  it.each(['', notice.slice(0, 25), notice.replace('11:30', '11:10'), notice.replace('，', '\n'), notice + '\n' + notice])(
    'checks current source text, including clause boundaries in %s', source => blocked(prepare(), source, month),
  )

  it('does not reapply a time after a manual edit is cleared, even if its confidence was restored', () => {
    const draft = prepare()
    const editedDraft = updateReviewItem(draft, draft.items[0].id, { deadline: '2026-04-12T10:00' })
    const cleared = updateReviewItem(editedDraft, draft.items[0].id, { deadline: '' })
    cleared.recognitionResult!.timePoints[0].confidence = 0.4
    expect(daySchedule(cleared, notice)?.items.map(i => i.itemId)).toEqual(cleared.items.slice(1).map(i => i.id))
  })

  it('does not include other dates, even on the same line', () => {
    const text = notice.slice(0, -1) + '，5月1日12:30前提交总结。'
    const draft = prepare(text)
    expect(draft.items).toHaveLength(4)
    const changed = applyDaySchedule(draft, text, month, edited)
    expect(changed.error).toBe('')
    expect(changed.draft.items[3]).toEqual(draft.items[3])
    expect(changed.draft.recognitionResult?.timePoints[3]).toEqual(draft.recognitionResult?.timePoints[3])
  })

  it.each(['archived', 'failed', 'processing', 'confirmed', 'rejected'] as const)('cannot change a %s draft', workflowStatus => {
    blocked({ ...prepare(), workflowStatus }, notice, month)
  })

  it('rejects a changed model, broken evidence, shared deadlines or inconsistent zones', () => {
    const base = prepare()
    for (const breakGraph of [
      (d: ExtractionDraft) => { d.recognitionResult!.modelName = 'remote-model' },
      (d: ExtractionDraft) => { d.recognitionResult!.evidence = [] },
      (d: ExtractionDraft) => { d.recognitionResult!.timePoints[0].relatedTaskTempIds.push(d.items[1].suggestion.id) },
      (d: ExtractionDraft) => { tasksOf(d.recognitionResult!)[0].timePointTempIds = [] },
      (d: ExtractionDraft) => { d.recognitionResult!.timePoints[1].timezone = 'America/New_York' },
      (d: ExtractionDraft) => { d.recognitionResult!.timePoints[0].rawText = '8:4' },
      (d: ExtractionDraft) => { d.recognitionResult!.timePoints[0].evidenceIds = [] },
      (d: ExtractionDraft) => { d.items[1].id = d.items[0].id },
      (d: ExtractionDraft) => { d.recognitionResult!.materials[0].relatedTaskTempIds.push(d.items[1].suggestion.id) },
      (d: ExtractionDraft) => { d.recognitionResult!.evidence.push(structuredClone(d.recognitionResult!.evidence[1])) },
    ]) {
      const draft = structuredClone(base)
      breakGraph(draft)
      blocked(draft, notice, month)
    }
  })
})
