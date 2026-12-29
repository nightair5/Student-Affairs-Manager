import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { buildLocalRecognition, recognitionToLegacySuggestions } from '../recognition/pipeline'
import { setEventDisposition } from '../recognition/eventDisposition'
import { updateReviewItem } from '../recognition/reviewEdits'
import { reviewPlanInput } from '../recognition/reviewState'
import type { ExtractionDraft } from '../types'
import { DraftReviewPanel } from './DraftReviewPanel'

function view(content: string, selected: boolean[], timeSelection?: boolean,
  decisions: Array<[number, 'ignored' | 'restored']> = [], legacy = false, edit?: (draft: ExtractionDraft) => void) {
  const createdAt = '2026-03-08T00:00:00.000Z'
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知', referenceTime: new Date(createdAt), timezone: 'Asia/Shanghai', projects: [],
  })
  expect(result.events).toHaveLength(selected.length)
  result.events.forEach((event, index) => { event.selected = selected[index] })
  if (timeSelection !== undefined) result.timePoints[0].selected = timeSelection
  if (legacy) result.quality.reviewReasons = ['活动地点待通知']
  let draft: ExtractionDraft = {
    id: 'preview', sourceId: 'original', status: '待确认', workflowStatus: 'needs_review',
    createdAt, updatedAt: createdAt, recognitionResult: result, items: [],
  }
  const feedback: ComponentProps<typeof DraftReviewPanel>['feedback'] = []
  for (const [index, decision] of decisions) {
    const next = setEventDisposition(draft, [], feedback, result.events[index].tempId, decision, createdAt)
    expect(next.error).toBe('')
    draft = next.draft
    feedback.push(next.feedback!)
  }
  draft.items = recognitionToLegacySuggestions(result).map(suggestion => ({
    id: 'preview-' + suggestion.id, suggestion, selected: result.standaloneTasks.find(t => t.tempId === suggestion.id)?.selected,
    status: '待确认', updatedAt: createdAt,
  }))
  edit?.(draft)
  const noop = vi.fn()
  const props: ComponentProps<typeof DraftReviewPanel> = {
    feedback, onApplyDaySchedule: noop, onApplyReplyDeadline: noop, onEventTime: noop, onClearDependency: noop,
    savedEvents: [], confirming: false, notice: null, onDismissNotice: noop, draft, source: null,
    onArchive: noop, onClose: noop, onEditItem: noop, onConfirm: noop, onItemNotice: noop, onConfirmAll: noop,
    projectWillCreate: false, projects: [], onProjectChoice: noop, onKeepExplicit: noop, onMoveTask: noop,
    onEventDecision: noop, onToggleRecognitionEntity: noop, onToggleTaskSelected: noop,
  }
  const snapshot = structuredClone(draft)
  const html = renderToStaticMarkup(createElement(DraftReviewPanel, props))
  expect(draft).toEqual(snapshot)
  const timeBox = html.slice(html.indexOf('时间节点'), html.indexOf('<h3>事件安排'))
  const boxes = timeBox.match(/<input type="checkbox"[^>]*>/gu) ?? []
  return { boxes, html, plan: reviewPlanInput(draft, [], undefined, feedback) }
}

it('explains a conflicting reschedule until the user supplies a replacement deadline', () => {
  const text = '请于4月30日16点前提交报告，截止顺延至1日14点。'
  const first = view(text, [])
  expect(first.html).toContain('与原文“顺延至”的先后顺序不符')
  expect(first.html).toContain('新时间待确认')
  expect(first.plan.error).toContain('截止时间')
  const fixed = view(text, [], undefined, [], false, draft => {
    Object.assign(draft, updateReviewItem(draft, draft.items[0].id, { deadline: '2026-05-01T14:00' }))
  })
  expect(fixed.html).not.toContain('先后顺序不符')
  expect(fixed.html).not.toContain('新时间待确认')
  expect(fixed.html).toContain('原截止时间“4月30日16点”不再生效')
  expect(fixed.plan.error).toBe('')
})

describe('event times reflect the pending event decision', () => {
  const text = '入围团队请于5月10日14点至16点参加答辩。'
  it('keeps both times visible but unchecked on an unselected event', () => {
    const { boxes, plan } = view(text, [false])
    expect(boxes).toHaveLength(2)
    for (const box of boxes) {
      expect(box).toContain('disabled')
      expect(box).not.toContain('checked')
    }
    expect(plan.selection?.eventTempIds ?? []).toEqual([])
    expect(plan.selection?.timePointTempIds ?? []).toEqual([])
  })
  it('shows both included times when the event is selected', () => {
    const { boxes, plan } = view(text, [true])
    expect(boxes).toHaveLength(2)
    for (const box of boxes) {
      expect(box).not.toContain('disabled')
      expect(box).toContain('checked')
    }
    expect(plan.selection?.eventTempIds).toHaveLength(1)
    expect(plan.selection?.timePointTempIds).toHaveLength(2)
  })
  it.each([[true, false], [false, true], [false, false], [true, true]])(
    'keeps other event decisions independent (%s, %s)', (first, second) => {
      const { boxes, plan } = view('5月10日14点参加面试。5月11日10点参加答辩。', [first, second])
      expect(boxes).toHaveLength(2)
      expect(boxes.map(box => box.includes('checked'))).toEqual([first, second])
      expect(boxes.map(box => box.includes('disabled'))).toEqual([!first, !second])
      expect(plan.selection?.timePointTempIds ?? []).toHaveLength(Number(first) + Number(second))
    },
  )
  it('does not reselect a time the user deliberately cleared', () => {
    const { boxes, plan } = view(text, [true], false)
    expect(boxes[0]).not.toContain('checked')
    expect(plan.error).toContain('起止时间')
  })
})

describe('pending review summary follows venue evidence', () => {
  const conflict = '面试定于4月18日14点在甲楼举行，地点为乙楼。'
  const clear = '4月19日15点参加班会。'
  const hold = '答辩定于4月20日14点，地点待定。'
  it.each([false, true])('does not claim the organizer promised an update for a conflict, old draft %s', legacy => {
    const { html } = view(conflict, [true], undefined, [], legacy)
    expect(html).toContain('活动地点待核对')
    expect(html).not.toContain('活动地点待通知')
    expect(html).toContain('请核对原文')
  })
  it('removes just the ignored venue and leaves no fabricated date confirmation', () => {
    const { html } = view(conflict + clear, [true, true], undefined, [[0, 'ignored']])
    expect(html).not.toMatch(/活动地点待|地点还不能确定|待确认日期已核对|待定时间已补充/u)
    expect(html).toContain('已忽略 · 面试')
  })
  it('restores a venue warning when its event is restored', () => {
    const { html } = view(conflict + clear, [true, true], undefined, [[0, 'ignored'], [0, 'restored']])
    expect(html).toContain('活动地点待核对')
  })
  it('keeps the notice for a different pending venue', () => {
    const { html } = view(conflict + hold, [true, true], undefined, [[0, 'ignored']])
    expect(html).toContain('活动地点待通知')
    expect(html).not.toContain('地点还不能确定')
  })
  it('does not borrow a location question from the same heading', () => {
    const { html } = view('复赛：' + conflict.slice(0, -1) + '，4月20日14点参加答辩。', [true, true], undefined, [[0, 'ignored']])
    expect(html).not.toMatch(/活动地点待|地点还不能确定/u)
  })
  it('omits a resolved eligibility prompt but keeps a venue question', () => {
    const { html } = view('入围答辩定于4月17日14点。' + conflict, [false, true], undefined, [[0, 'ignored']])
    expect(html).not.toContain('请核对条件或可选事项')
    expect(html).toContain('活动地点待核对')
  })
})

describe('确认前按任务区分材料渠道', () => {
  const separate = '明天16点前在教务系统交报告，另于明天16点前在学院办公室交报告。'
  function cards(html: string) {
    return [...html.matchAll(/<article class="review-item">([\s\S]*?)<\/article>/gu)]
      .map(match => match[1].replace(/<details\b[\s\S]*?<\/details>/gu, ''))
  }

  it.each([false, true])('同名、同时两项按关联标识取渠道，材料倒序 %s', reverse => {
    const { html } = view(separate, [], undefined, [], false, draft => {
      if (reverse) draft.recognitionResult?.materials.reverse()
    })
    const [first, second] = cards(html)
    expect(first).toContain('教务系统')
    expect(first).not.toContain('学院办公室')
    expect(second).toContain('学院办公室')
    expect(second).not.toContain('教务系统')
    for (const card of [first, second]) {
      const id = card.match(/aria-describedby="([^"]+)"/u)?.[1]
      expect(id).toBeTruthy()
      expect(card).toContain('id="' + id + '"')
      expect(card.split('aria-describedby="' + id + '"')).toHaveLength(4)
    }
    const dates = html.slice(html.indexOf('<h3>时间节点'))
    expect(dates).toContain('交报告（教务系统）')
    expect(dates).toContain('交报告（学院办公室）')
  })

  it('已确认第一份后只为余下的一项提供原文渠道', () => {
    const { html } = view(separate, [], undefined, [], false, draft => {
      draft.items[0].status = '已确认'
    })
    const rows = cards(html)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain('学院办公室')
    expect(rows[0]).not.toContain('教务系统')
  })

  it('两份材料去向不同，摘要同时保留对象与渠道', () => {
    const { html } = view('请提交报告和申请表，报告提交渠道为甲平台，申请表提交渠道为乙平台。', [])
    const [card] = cards(html)
    expect(card).toContain('报告交至甲平台')
    expect(card).toContain('申请表交至乙平台')
  })

  it('材料手动取消后不能暗示该材料仍会保存', () => {
    const { html } = view(separate, [], undefined, [], false, draft => {
      draft.recognitionResult!.materials[0].selected = false
      draft.items[0].suggestion.materials = []
    })
    const [first, second] = cards(html)
    expect(first).toContain('教务系统（材料未选）')
    expect(second).not.toContain('材料未选')
  })

  it('只有已更正的去向出现在摘要，无渠道时不添加空行', () => {
    const { html } = view('请交报告到甲平台，现改为乙平台。请打印讲义。', [])
    const [first, second] = cards(html)
    expect(first).toContain('乙平台')
    expect(first).not.toContain('甲平台')
    expect(second).not.toMatch(/原文渠道|aria-describedby/u)
  })

  it('无任务关联的询问应有一次可定位提示，不能被理解成原提交存疑', () => {
    const { html } = view('明天17点前在教务系统交报告，另交报告至学院办公室吗？', [])
    expect(html.match(/通知在询问交件要求/gu)).toHaveLength(1)
    expect(html).toContain('核对原文')
    expect(cards(html)[0]).not.toMatch(/核对提交原文|提交待核对/u)
  })

  it('省略材料的追加要求既能看到去向也只出现一处核对提示', () => {
    const { html } = view('明天17点前交报告，另交一份至学院办公室。', [])
    expect(html.match(/通知未重复写明材料名称/gu)).toHaveLength(1)
    expect(cards(html)[1]).toContain('学院办公室')
    expect(cards(html)[1]).toContain('核对提交原文')
  })
})
