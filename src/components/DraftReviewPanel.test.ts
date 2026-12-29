import { createReviewWrites } from '../lib/reviewWrites'
import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { buildLocalRecognition, recognitionToLegacySuggestions } from '../recognition/pipeline'
import { setEventDisposition } from '../recognition/eventDisposition'
import { updateReviewItem } from '../recognition/reviewEdits'
import { reviewPlanInput } from '../recognition/reviewState'
import type { ExtractionDraft } from '../types'
import { createMaterialEditor, type MaterialInput, type MaterialIntent } from './reviewMaterialInput'
import { inspectMaterialRename } from '../recognition/materialRename'
import { draftItemActions } from './draftItemActions'
import { DraftReviewPanel } from './DraftReviewPanel'

function view(content: string, selected: boolean[], timeSelection?: boolean,
  decisions: Array<[number, 'ignored' | 'restored']> = [], legacy = false, edit?: (draft: ExtractionDraft) => void,
  source: ComponentProps<typeof DraftReviewPanel>['source'] = null) {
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
    savedEvents: [], confirming: false, notice: null, onDismissNotice: noop, draft, source,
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

describe('提前交件时核对前置事项的日期', () => {
  const content = '请于4月7日前填写报名表，4月12日10点前交到院办并上传至教学平台。'
  function change(index: number, deadline: string) {
    return view(content, [], undefined, [], false, draft => {
      Object.assign(draft, updateReviewItem(draft, draft.items[index].id, { deadline }))
    })
  }
  it('只在改早的上传项提示，保留用户手改时间并允许确认', () => {
    const { html, plan } = change(2, '2026-04-06T09:00')
    expect(plan.error).toBe('')
    expect(plan.selection?.taskTempIds).toHaveLength(3)
    expect(html.match(/请核对截止时间/gu)).toHaveLength(1)
    expect(html).toContain('“填写报名表”的截止时间')
    expect(html).toContain('晚于“上传报名表”')
    expect(html).not.toContain('晚于“交报名表”')
    expect(html).toContain('09:00')
  })
  it('前置事项被推迟时关联的两项同时提示', () => {
    const { html } = change(0, '2026-04-12T11:00')
    expect(html.match(/请核对截止时间/gu)).toHaveLength(2)
    expect(html).toContain('晚于“交报名表”')
    expect(html).toContain('晚于“上传报名表”')
  })
  it('恢复顺序或只知道同一天时不提示', () => {
    expect(change(2, '2026-04-07T08:00').html).not.toContain('请核对截止时间')
    expect(change(2, '2026-04-13T10:00').html).not.toContain('请核对截止时间')
  })
})

describe('确认条件材料的原文', () => {
  const attachment = '使用校外数据的同学还要随报名表附授权书'
  const content = '请于4月7日前提交报名表，提交渠道：学院办公室。请于4月9日前上传调研报告。' + attachment + '。'
  function list(id = 'original', rawText = content, edit?: (draft: ExtractionDraft) => void) {
    const source = { type: 'text', title: '匿名通知', createdAt: '2026-03-08T00:00:00Z',
      extractionStatus: '待确认', contentPreview: content, id, rawText } as const
    const { html } = view(content, [], undefined, [], false, edit, source)
    return html.split('<h3>材料</h3>')[1].split('</section>')[0]
  }
  it.each([false, true])('依据按材料匹配，颠倒证据数组 %s', reverse => {
    const rows = list('original', content, draft => {
      if (reverse) draft.recognitionResult!.evidence.reverse()
    })
    expect(rows).toContain(attachment)
    expect(rows).not.toContain('提交渠道：学院办公室')
    expect(rows).toContain('授权书 · 按需勾选')
    expect(rows).toContain('提交至学院办公室')
    expect(rows.match(/定位授权书的原文/gu)).toHaveLength(1)
    expect(rows).not.toMatch(/<label>(?:(?!<\/label>)[\s\S])*?<button/u)
    expect(rows.match(/type="checkbox"/gu)).toHaveLength(3)
  })
  it.each([['other', content], ['original', '已更换原文'], ['original', '']])('错误来源不冒充原文 %s %s', (id, text) => {
    const rows = list(id, text)
    expect(rows).not.toContain(attachment)
    expect(rows).not.toContain('定位授权书的原文')
    expect(rows).toContain('请核对适用条件')
  })
  it('完全重复的引文可见但不指向第一个匹配', () => {
    const rows = list('original', content + attachment + '。')
    expect(rows).toContain(attachment)
    expect(rows).not.toContain('定位授权书的原文')
  })
  it('只有渠道证据时提醒人工核对', () => {
    const rows = list('original', content, draft => {
      const result = draft.recognitionResult!
      const material = result.materials.find(m => m.name === '授权书')!
      material.evidenceIds = [result.evidence.find(e => e.quote === '提交渠道：学院办公室')!.id]
    })
    expect(rows).not.toContain('提交渠道：学院办公室')
    expect(rows).toContain('请核对适用条件')
    expect(rows).not.toContain('定位授权书的原文')
  })
})

describe('核对材料时的格式原文', () => {
  it.each(['PDF或DOCX', 'PDF和DOCX', 'PDF、DOCX任选其一'])('只在关联原文可核实时展示 %s', phrase => {
    const text = '请于4月7日前提交申请表（' + phrase + '）和成绩单（PDF）。'
    const source = { type: 'text', title: '匿名通知', createdAt: '2026-03-08T00:00:00Z',
      extractionStatus: '待确认', contentPreview: text } as const
    const labels = (id: string, rawText?: string) => {
      const { html } = view(text, [], undefined, [], false, undefined, { ...source, id, rawText })
      return html.split('<h3>材料</h3>')[1].split('</section>')[0]
    }
    const verified = labels('original', text)
    expect(verified).toContain('原文“' + phrase + '”')
    expect(verified.match(/type="checkbox"/gu)).toHaveLength(2)
    for (const other of [labels('wrong-source', text), labels('original'), labels('original', '更正后的通知')]) {
      expect(other).not.toContain('原文“')
      expect(other).toContain('格式涉及 PDF、DOCX（请核对原文）')
    }
  })
})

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

describe('材料编辑在确认或关闭前校验并等待新草稿', () => {
  function edit(content = '请提交报名表。') {
    let current!: ExtractionDraft
    view(content, [], undefined, [], false, draft => { current = draft })
    const id = current.items[0].id
    const saved = vi.fn()
    const actions = () => draftItemActions(current, change => { current = change(current); saved() }, vi.fn())
    let input: MaterialInput | null = null
    const editor = createMaterialEditor(next => { input = next })
    return {
      editor, id, saved, input: () => input, draft: () => current,
      apply: (intent?: MaterialIntent) => editor.apply(current, actions().onUpdate, intent),
      resume: () => editor.resume(input, current),
    }
  }

  it.each(['编辑中', '中文输入', '名称未填完整', '父级未保存'])('%s 时请求浏览器提醒，放弃后解除', state => {
    const { editor, id, apply, resume, draft, saved } = edit()
    const page = new EventTarget()
    const stop = editor.watch(page)
    const mayLeave = () => page.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    expect(mayLeave()).toBe(true)
    editor.change(id, state === '名称未填完整' ? '报名表，' : '报名表、授权书', state === '中文输入')
    if (state === '名称未填完整' || state === '中文输入') expect(apply('close')).toBe(false)
    if (state === '父级未保存') {
      editor.apply(draft(), () => true)
      resume()
    }
    expect(mayLeave()).toBe(false)
    expect(saved).not.toHaveBeenCalled()
    editor.discard()
    expect(mayLeave()).toBe(true)
    stop()
  })

  it('材料回显和队列完成分别解除保护，先结束的一方不应影响另一方', async () => {
    const { editor, id, apply, resume } = edit()
    const page = new EventTarget()
    const mayLeave = () => page.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    const stop = editor.watch(page)
    const enqueue = createReviewWrites(page)
    editor.change(id, '报名表、授权书')
    await enqueue(async () => '旧保存')
    expect(mayLeave()).toBe(false)
    expect(apply('close')).toBe(false)
    expect(mayLeave()).toBe(false)
    const write = enqueue(async () => '新保存')
    expect(resume()).toBe('close')
    expect(mayLeave()).toBe(false)
    await write
    expect(mayLeave()).toBe(true)
    stop()
  })

  it('同值不保存，重复挂载与卸载不会遗留提示', () => {
    const { editor, id, saved, apply } = edit()
    const page = new EventTarget()
    const mayLeave = () => page.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    const stop = editor.watch(page)
    editor.change(id, ' 报名表 ')
    expect(apply()).toBe(true)
    expect(mayLeave()).toBe(true)
    editor.change(id, '报名表、照片')
    stop()
    expect(mayLeave()).toBe(true)
    const again = editor.watch(page)
    expect(mayLeave()).toBe(false)
    again()
    expect(mayLeave()).toBe(true)
    expect(saved).not.toHaveBeenCalled()
  })

  it.each(['报名表、、证明', '、授权书', '报名表， ', '报名表,  ,授权书', '表'.repeat(101),
    Array.from({ length: 21 }, (_, i) => '附件' + i).join('、')])('无效输入不能携带旧值确认或关闭，放弃后可以恢复 %s', text => {
    const { editor, id, saved, apply, resume, draft, input } = edit()
    const before = draft()
    editor.change(id, text)
    expect(apply()).toBe(false)
    expect(input()?.error).toMatch(/名称|20 项/u)
    for (const intent of ['all', { id }, 'close'] as const) {
      expect(apply(intent)).toBe(false)
      expect(resume()).toBeUndefined()
    }
    expect(input()?.text).toBe(text)
    expect(draft()).toBe(before)
    expect(saved).not.toHaveBeenCalled()
    editor.discard()
    expect(input()).toBeNull()
    expect(apply('close')).toBe(true)
  })

  it.each(['all', 'one', 'close'])('快速操作 %s 只在草稿回显后继续，输入期间不刷历史', action => {
    const { editor, id, saved, apply, resume, draft, input } = edit()
    const intent = action === 'one' ? { id } : action as 'all' | 'close'
    editor.change(id, '报名表，', true)
    expect(apply('close')).toBe(false)
    expect(input()?.error).toBe('')
    editor.change(id, '报名表，讲', false)
    editor.change(id, '报名表，讲义')
    expect(saved).not.toHaveBeenCalled()
    expect(apply(intent)).toBe(false)
    expect(resume()).toEqual(intent)
    expect(resume()).toBeUndefined()
    expect(input()).toBeNull()
    expect(saved).toHaveBeenCalledTimes(1)
    expect(draft().items[0].history).toHaveLength(1)
    expect(draft().items[0].suggestion.materials).toEqual(['报名表', '讲义'])
    expect(reviewPlanInput(draft(), []).selection?.materialTempIds).toHaveLength(2)
  })

  it('一次失焦后在旧渲染里点确认，只使用新版本且不重复写入', () => {
    const { editor, id, draft, input } = edit()
    const before = draft()
    let after = before
    const update = vi.fn(() => {
      after = updateReviewItem(before, id, { materials: ['授权书'] })
      return true
    })
    editor.change(id, '授权书')
    expect(editor.apply(before, update)).toBe(false)
    const previous = input()
    expect(editor.apply(before, update, { id })).toBe(false)
    expect(editor.resume(previous, after)).toBeUndefined()
    expect(editor.resume(input(), after)).toEqual({ id })
    expect(editor.resume(input(), after)).toBeUndefined()
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('有效名称仍受未选材料占用的总容量限制，拒绝后可以修正', () => {
    const { editor, id, draft, input, saved, apply, resume } = edit('请提交报名表和（成绩单或奖状，二选一）。')
    editor.change(id, Array.from({ length: 20 }, (_, i) => '附件' + i).join('、'))
    expect(apply('all')).toBe(false)
    expect(input()?.error).toContain('未保存')
    expect(saved).not.toHaveBeenCalled()
    editor.change(id, '报名表，授权书')
    expect(apply('close')).toBe(false)
    expect(resume()).toBe('close')
    expect(saved).toHaveBeenCalledTimes(1)
    expect(draft().items[0].suggestion.materials).toEqual(['报名表', '授权书'])
    expect(reviewPlanInput(draft(), []).error).toContain('选一')
  })

  it('失焦和立即确认使用同一次更新，父级未采用时保留输入', () => {
    const { editor, id, draft, input } = edit()
    const write = vi.fn(() => true)
    editor.change(id, '报名表、授权书')
    expect(editor.apply(draft(), write)).toBe(false)
    expect(editor.apply(draft(), write, 'all')).toBe(false)
    expect(write).toHaveBeenCalledTimes(1)
    expect(editor.resume(input(), draft())).toBeUndefined()
    expect(input()?.error).toContain('未保存')
    expect(input()?.text).toBe('报名表、授权书')
  })

  it('修正后可继续，整框清空有效，同值不会重复记录', () => {
    const { editor, id, draft, saved, apply, resume } = edit()
    editor.change(id, '报名表、')
    expect(apply()).toBe(false)
    editor.change(id, ' 报名表 ')
    expect(apply()).toBe(true)
    expect(saved).not.toHaveBeenCalled()
    editor.change(id, '')
    expect(apply()).toBe(false)
    expect(resume()).toBeUndefined()
    expect(draft().items[0].suggestion.materials).toEqual([])
    expect(saved).toHaveBeenCalledTimes(1)
  })
})

describe('材料改名与更换原件需明确选择', () => {
  function session() {
    let draft!: ExtractionDraft
    view('请于4月12日17点前在教务系统上传课程海报。课程海报格式为A1竖版PDF。课程海报命名为课程编号。',
      [], undefined, [], false, value => { draft = value })
    const id = draft.items[0].id
    const saved = vi.fn()
    const actions = () => draftItemActions(draft, change => { draft = change(draft); saved() }, vi.fn())
    let input: MaterialInput | null = null
    const editor = createMaterialEditor(next => { input = next }, inspectMaterialRename)
    editor.change(id, '研究计划书')
    return {
      editor, id, saved, input: () => input, draft: () => draft,
      apply: (intent?: MaterialIntent) => editor.apply(draft, actions().onUpdate, intent),
      decide: (choice: 'rename' | 'replace') => editor.decide(choice, actions().onMaterialDecision),
      resume: () => editor.resume(input, draft),
    }
  }

  it('等待改名或更换时请求离开提醒，决定回显后解除', () => {
    const { editor, apply, decide, resume, saved } = session()
    const page = new EventTarget()
    const stop = editor.watch(page)
    const mayLeave = () => page.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    expect(apply('close')).toBe(false)
    expect(mayLeave()).toBe(false)
    expect(saved).not.toHaveBeenCalled()
    decide('rename')
    expect(mayLeave()).toBe(false)
    resume()
    expect(mayLeave()).toBe(true)
    expect(saved).toHaveBeenCalledTimes(1)
    stop()
  })

  it.each(['rename', 'replace'] as const)('先拦住单项、批量与关闭，仅执行一次选择并等待重新确认 %s', choice => {
    const { editor, id, apply, decide, resume, saved, draft, input } = session()
    const original = draft()
    for (const intent of [undefined, 'all', { id }, 'close'] as const) {
      expect(apply(intent)).toBe(false)
      expect(resume()).toBeUndefined()
      expect(input()?.pending).toMatchObject({ oldName: '课程海报', newName: '研究计划书',
        submissionChannel: '教务系统', formatRequirements: ['A1竖版PDF'], namingRequirements: ['课程编号'] })
      expect(draft()).toBe(original)
    }
    expect(saved).not.toHaveBeenCalled()
    decide(choice)
    decide(choice === 'rename' ? 'replace' : 'rename')
    expect(saved).toHaveBeenCalledTimes(1)
    expect(resume()).toBeUndefined()
    expect(input()).toBeNull()
    expect(draft().items[0].status).toBe('待确认')
    expect(draft().recognitionResult!.materials[0]).toMatchObject({
      name: '研究计划书', submissionChannel: choice === 'rename' ? '教务系统' : null,
    })
    expect(apply('all')).toBe(true)
    editor.change(id, '研究计划书、说明信')
    expect(apply()).toBe(false)
    expect(input()?.pending).toBeUndefined()
    expect(resume()).toBeUndefined()
    expect(saved).toHaveBeenCalledTimes(2)
  })

  it('旧选择不能覆盖变更的材料要求，用户可放弃本次输入', () => {
    const { editor, apply, decide, saved, draft, input } = session()
    apply('all')
    draft().recognitionResult!.materials[0].quantity = 3
    decide('rename')
    expect(saved).not.toHaveBeenCalled()
    expect(input()?.error).toBeTruthy()
    expect(apply('all')).toBe(false)
    editor.discard()
    expect(apply('all')).toBe(true)
    expect(draft().recognitionResult!.materials[0]).toMatchObject({ name: '课程海报', quantity: 3 })
  })

  it('再次输入和组合输入使旧选择无效，失焦按最新名称重新核对', () => {
    const { editor, id, apply, decide, saved, draft, input } = session()
    apply('close')
    editor.change(id, '课', true)
    decide('replace')
    expect(input()?.pending).toBeUndefined()
    expect(apply()).toBe(false)
    editor.change(id, '课程展示图', false)
    expect(apply()).toBe(false)
    expect(input()?.pending?.newName).toBe('课程展示图')
    editor.change(id, '课程海报')
    expect(apply()).toBe(true)
    expect(draft().items[0].history).toBeUndefined()
    expect(saved).not.toHaveBeenCalled()
  })
})
