import { describe, expect, it } from 'vitest'
import type { ExtractionDraft } from '../types'
import { buildLocalRecognition, recognitionToLegacySuggestions } from '../recognition/pipeline'
import { draftItemActions, type DraftItemBindings } from './draftItemActions'

function setup() {
  const now = '2026-03-08T00:00:00.000Z'
  const recognitionResult = buildLocalRecognition({
    content: '4月8日17点前提交报名表和授权书。', sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date(now), timezone: 'Asia/Shanghai', projects: [],
  })
  let current: ExtractionDraft = {
    id: 'draft', sourceId: 'original', status: '待确认', workflowStatus: 'needs_review', recognitionResult,
    createdAt: now, updatedAt: now, items: recognitionToLegacySuggestions(recognitionResult).map(suggestion => ({
      id: 'item-' + suggestion.id, suggestion, selected: true, status: '待确认', updatedAt: now,
    })),
  }
  const feedback: Parameters<DraftItemBindings['onEditItem']>[1][] = []
  const notices: Parameters<DraftItemBindings['onItemNotice']>[0][] = []
  const bind = () => draftItemActions(current, (apply, record) => {
    current = apply(current)
    if (record) feedback.push(record)
  }, note => notices.push(note))
  return { bind, read: () => current, id: current.items[0].id, feedback, notices }
}

describe('review actions in the lazy panel', () => {
  it('applies rapid changes and undo to the latest draft while preserving the original', () => {
    const { bind, read, id, notices, feedback } = setup()
    const original = read()
    const snapshot = structuredClone(original)
    const panel = bind()
    panel.onUpdate(id, { title: '送交申请材料' })
    panel.onUpdate(id, { priority: '高' })
    panel.onReject(id)
    expect(read().items[0].status).toBe('已拒绝')
    notices.at(-1)?.undo?.()
    expect(read().items[0]).toMatchObject({ status: '待确认', suggestion: { title: '送交申请材料', priority: '高' } })
    expect(feedback.map(row => row?.correctedKind)).toEqual(['fields:title', 'fields:priority', 'rejected'])
    expect(original).toEqual(snapshot)
  })

  it('preserves both material links and traceable rejection when a split is merged back', () => {
    const { bind, read, id, feedback } = setup()
    bind().onSplitTask(id)
    expect(read().items.map(i => i.suggestion.materials)).toEqual([['报名表'], ['授权书']])
    const second = read().items[1].id
    bind().onMergeTask(second, id)
    expect(read().items.map(i => i.status)).toEqual(['待确认', '已拒绝'])
    expect(read().items[0].suggestion.materials).toEqual(['报名表', '授权书'])
    expect(feedback.map(row => row?.action)).toEqual(['split', 'merged'])
  })

  it('signals which material updates were accepted instead of falling through to confirmation', () => {
    const { bind, read, id, feedback } = setup()
    const original = read()
    expect(bind().onUpdate(id, { materials: ['报名表', '  ', '授权书'] })).toBe(false)
    expect(bind().onUpdate(id, { materials: ['讲'.repeat(101)] })).toBe(false)
    expect(read()).toBe(original)
    expect(feedback).toHaveLength(0)
    expect(bind().onUpdate(id, { materials: [] })).toBe(true)
    expect(read().items[0].suggestion.materials).toEqual([])
  })

  it('rejects oversize edits without inserting feedback or mutating the draft', () => {
    const { bind, read, id, feedback, notices } = setup()
    const original = read()
    bind().onUpdate(id, { materials: ['表'.repeat(101)] })
    expect(read()).toBe(original)
    expect(feedback).toHaveLength(0)
    expect(notices[0].text).toContain('100 字')
  })
})
