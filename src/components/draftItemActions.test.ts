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
  function reopen() { current = JSON.parse(JSON.stringify(current)) as ExtractionDraft }
  return { bind, read: () => current, reopen, id: current.items[0].id, feedback, notices }
}

describe('review actions in the lazy panel', () => {
  it('清空后重开草稿，原来跟随标题的动作继续同步', () => {
    const { bind, read, id, reopen } = setup()
    const original = read().items[0].suggestion
    expect(original.nextAction).toBe(original.title)
    bind().onUpdate(id, { title: '' })
    reopen()
    bind().onUpdate(id, { title: '上传申请材料' })
    expect(read().items[0].suggestion).toMatchObject({ title: '上传申请材料', nextAction: '上传申请材料' })
    expect(read().items[0].history?.map(h => h.after)).toEqual([
      expect.stringContaining('"nextAction":""'), expect.stringContaining('"nextAction":"上传申请材料"'),
    ])
  })

  it('同一次渲染先改动作后改标题，不得覆盖最新手改', () => {
    const { bind, read, id } = setup()
    const panel = bind()
    panel.onUpdate(id, { nextAction: '先核对报送渠道' })
    panel.onUpdate(id, { title: '打印申请材料' })
    expect(read().items[0].suggestion).toMatchObject({ title: '打印申请材料', nextAction: '先核对报送渠道' })
  })

  it('显式提交的动作优先，改名、拒绝及撤销后仍可读回', () => {
    const { bind, read, id, notices, reopen } = setup()
    const panel = bind()
    panel.onUpdate(id, { title: '上传材料', nextAction: '先核对申请人信息' })
    panel.onUpdate(id, { title: '' })
    panel.onUpdate(id, { title: '上传材料清单' })
    bind().onReject(id)
    notices.at(-1)?.undo?.()
    reopen()
    expect(read().items[0]).toMatchObject({ status: '待确认', suggestion: { title: '上传材料清单', nextAction: '先核对申请人信息' } })
  })

  it('补充步骤先改下一步，再改名时保留人工动作', () => {
    const { bind, read, id, reopen } = setup()
    bind().onSplitTask(id)
    bind().onSplitTask(read().items[1].id)
    const addition = read().items[2]
    expect(addition.suggestion.title).toBe('补充步骤（请编辑）')
    bind().onUpdate(addition.id, { nextAction: '核对回执号码' })
    reopen()
    bind().onUpdate(addition.id, { title: '保存回执' })
    expect(read().items[2].suggestion).toMatchObject({ title: '保存回执', nextAction: '核对回执号码' })
  })

  it('同批连续输入标题，在动作未手改时跟随最新文字', () => {
    const { bind, read, id } = setup()
    const panel = bind()
    for (const title of ['', '上', '上传', '上传申请表']) panel.onUpdate(id, { title })
    expect(read().items[0].suggestion).toMatchObject({ title: '上传申请表', nextAction: '上传申请表' })
  })

  it('标题输入中途与手改动作相同，不得重新绑定', () => {
    const { bind, read, id, reopen } = setup()
    bind().onUpdate(id, { nextAction: '打印' })
    bind().onUpdate(id, { title: '打印' })
    bind().onUpdate(id, { priority: '高' })
    reopen()
    bind().onUpdate(id, { title: '打印交流材料' })
    expect(read().items[0].suggestion).toMatchObject({ title: '打印交流材料', nextAction: '打印' })
  })

  it('拆分原有任务保留手改动作，新拆出的任务使用自身标题', () => {
    const { bind, read, id, reopen } = setup()
    bind().onUpdate(id, { nextAction: '给申请人打电话' })
    reopen()
    bind().onSplitTask(id)
    expect(read().items.map(i => [i.suggestion.title, i.suggestion.nextAction])).toEqual([
      ['提交报名表', '给申请人打电话'], ['提交授权书', '提交授权书'],
    ])
  })

  it('标题和动作都为空时，手动清空的动作不会被推断为跟随', () => {
    const { bind, read, id } = setup()
    bind().onUpdate(id, { nextAction: '' })
    bind().onUpdate(id, { title: '' })
    bind().onUpdate(id, { title: '修改材料' })
    expect(read().items[0].suggestion.nextAction).toBe('')
  })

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
