import { describe, expect, it } from 'vitest'
import type { ExtractionDraft } from '../types'
import { buildLocalRecognition, recognitionToLegacySuggestions } from './pipeline'
import { reviewDeadlineOrder } from './reviewDeadlineOrder'
import { tasksOf } from './reviewFacts'

function fixture() {
  const createdAt = '2026-03-08T00:00:00.000Z'
  const result = buildLocalRecognition({
    content: '请于4月7日前填写报名表，4月12日10点前交到院办。', sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date(createdAt), timezone: 'Asia/Shanghai', projects: [],
  })
  const draft: ExtractionDraft = {
    id: 'preview', sourceId: 'original', status: '待确认', workflowStatus: 'needs_review',
    createdAt, updatedAt: createdAt, recognitionResult: result,
    items: recognitionToLegacySuggestions(result).map(suggestion => ({
      id: 'preview-' + suggestion.id, suggestion, selected: true, status: '待确认', updatedAt: createdAt,
    })),
  }
  const [before, after] = result.timePoints
  before.normalizedValue = '2026-04-13'
  const saved = { id: 'task:preview:' + draft.items[0].suggestion.id, title: '更新后的表名', deadline: '2026-04-14', status: '进行中' } as const
  return { draft, result, before, after, saved }
}

describe('草稿前置与后续事项的截止顺序', () => {
  it('已确认步骤只读当前正式任务的名称和日期', () => {
    const { draft, saved } = fixture()
    draft.items[0].status = '已确认'
    draft.items[0].selected = false
    const copy = structuredClone(draft)
    expect(reviewDeadlineOrder(draft, [saved])).toMatchObject([{ before: { title: saved.title, value: saved.deadline } }])
    expect(reviewDeadlineOrder(draft)).toEqual([])
    expect(reviewDeadlineOrder(draft, [{ ...saved, id: saved.id + '-other' }])).toEqual([])
    expect(reviewDeadlineOrder(draft, [{ ...saved, status: '已完成' }])).toEqual([])
    for (const deadline of ['', '2026-04-11', '2026-04-12T09:30']) {
      expect(reviewDeadlineOrder(draft, [{ ...saved, deadline }])).toEqual([])
    }
    expect(draft).toEqual(copy)
  })
  it.each([0, 1])('任一端未选、被拒绝或日期不明时跳过 %s', index => {
    const { draft, result } = fixture()
    expect(reviewDeadlineOrder(draft)).toHaveLength(1)
    const item = draft.items[index]
    const point = result.timePoints[index]
    item.selected = false
    expect(reviewDeadlineOrder(draft)).toEqual([])
    item.selected = true
    item.status = '已拒绝'
    expect(reviewDeadlineOrder(draft)).toEqual([])
    item.status = '待确认'
    point.selected = false
    expect(reviewDeadlineOrder(draft)).toEqual([])
    point.selected = true
    point.needsConfirmation = true
    expect(reviewDeadlineOrder(draft)).toEqual([])
    point.needsConfirmation = false
    const extra = point.tempId + '-extra'
    result.timePoints.push({ ...point, tempId: extra })
    // Stale reverse-only points do not compete with an actively linked deadline.
    expect(reviewDeadlineOrder(draft)).toHaveLength(1)
    tasksOf(result).find(task => task.tempId === item.suggestion.id)!.timePointTempIds.push(extra)
    expect(reviewDeadlineOrder(draft)).toEqual([])
    result.timePoints.at(-1)!.selected = false
    expect(reviewDeadlineOrder(draft)).toHaveLength(1)
  })
  it('按日期所在的时区核对同一天，不把没有时刻的日期当作零点', () => {
    const { draft, after } = fixture()
    after.timezone = 'America/New_York'
    after.normalizedValue = '2026-04-12T19:00:00Z'
    expect(reviewDeadlineOrder(draft)).toEqual([])
    after.normalizedValue = '2026-04-12T15:59:00Z'
    expect(reviewDeadlineOrder(draft)).toMatchObject([{ zone: 'Asia/Shanghai' }])
  })
  it('两端都有时刻时比较实际先后', () => {
    const { draft, before, after } = fixture()
    Object.assign(before, { precision: 'exact', isAllDay: false, normalizedValue: '2026-04-12T10:00' })
    after.timezone = 'America/New_York'
    after.normalizedValue = '2026-04-11T22:00:00-04:00'
    expect(reviewDeadlineOrder(draft)).toEqual([])
    after.normalizedValue = '2026-04-11T21:59:00-04:00'
    expect(reviewDeadlineOrder(draft)).toHaveLength(1)
    before.normalizedValue = '2026-02-31T10:00:00+08:00'
    expect(reviewDeadlineOrder(draft)).toEqual([])
  })
  it('不把上级任务、重复或缺失的关联误当为多条提醒', () => {
    const { draft, result } = fixture()
    const [first, second] = tasksOf(result)
    second.parentTempId = first.tempId
    second.dependencyTempIds = [second.tempId, 'unknown']
    expect(reviewDeadlineOrder(draft)).toEqual([])
    second.dependencyTempIds = [first.tempId, first.tempId]
    expect(reviewDeadlineOrder(draft)).toHaveLength(1)
    draft.items.push({ ...draft.items[0] })
    expect(reviewDeadlineOrder(draft)).toEqual([])
  })
})
