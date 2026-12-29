import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { buildLocalRecognition } from '../recognition/pipeline'
import { reviewPlanInput } from '../recognition/reviewState'
import type { ExtractionDraft } from '../types'
import { DraftReviewPanel } from './DraftReviewPanel'

function view(content: string, selected: boolean[], timeSelection?: boolean) {
  const createdAt = '2026-03-08T00:00:00.000Z'
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知', referenceTime: new Date(createdAt), timezone: 'Asia/Shanghai', projects: [],
  })
  expect(result.events).toHaveLength(selected.length)
  result.events.forEach((event, index) => { event.selected = selected[index] })
  if (timeSelection !== undefined) result.timePoints[0].selected = timeSelection
  const draft: ExtractionDraft = {
    id: 'preview', sourceId: 'original', status: '待确认', workflowStatus: 'needs_review',
    createdAt, updatedAt: createdAt, recognitionResult: result, items: [],
  }
  const noop = vi.fn()
  const props: ComponentProps<typeof DraftReviewPanel> = {
    feedback: [], onApplyDaySchedule: noop, onApplyReplyDeadline: noop, onEventTime: noop, onClearDependency: noop,
    savedEvents: [], confirming: false, notice: null, onDismissNotice: noop, draft, source: null,
    onArchive: noop, onClose: noop, onUpdate: noop, onConfirm: noop, onReject: noop, onConfirmAll: noop,
    projectWillCreate: false, projects: [], onProjectChoice: noop, onKeepExplicit: noop, onMoveTask: noop,
    onEventDecision: noop, onToggleRecognitionEntity: noop, onToggleTaskSelected: noop, onSplitTask: noop, onMergeTask: noop,
  }
  const snapshot = structuredClone(draft)
  const html = renderToStaticMarkup(createElement(DraftReviewPanel, props))
  expect(draft).toEqual(snapshot)
  const timeBox = html.slice(html.indexOf('时间节点'), html.indexOf('<h3>事件安排'))
  const boxes = timeBox.match(/<input type="checkbox"[^>]*>/gu) ?? []
  return { boxes, html, plan: reviewPlanInput(draft, []) }
}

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
