import type { ScopedAction } from './noticeScope'
import { requirementEnd } from './formChanges'
import type { WithdrawalNote } from './withdrawn'

const cancelled = /^(?:以上|上述)(?:安排|事项|要求|任务|步骤)?(?:均|都)?(?:已|已经|现已)?(?:取消|作废|撤销)(?:了)?$/u
const delegated = /^(?:以上|上述)(?:安排|事项|要求|任务|步骤)?(?:均|都)?(?:由(?:班长|学院|老师|导师|工作人员|辅导员|任课教师|指导教师)负责|无需(?:学生|同学|本人)(?:操作|办理|填写|交件|提交|上传))$/u
type Clause = { start: number; end: number; text: string }

// A standalone “以上均取消” qualifies the most recent instruction group.
// A new sentence of actions starts a fresh group. Only fields proven to
// belong to its last action can fill the gap before the withdrawal.
export function collectiveWithdrawal(source: string, notes: WithdrawalNote[]) {
  const starts = new Map<ScopedAction, number>()
  const pending: Array<{
    group: ScopedAction[]; start: number; end: number; boundary: number; quote: string; message: string
  }> = []
  function collect(items: ScopedAction[], piece: Clause, end: number) {
    const text = piece.text.replace(/\s+/gu, '')
    if (!cancelled.test(text) && !delegated.test(text)) return
    const last = items.at(-1)
    if (!last) return
    const start = starts.get(last)
    if (start === undefined || piece.start < end || piece.start - start > 2400) return
    const question = /[？?]/u.test(source.charAt(piece.end))
    const statement = source.slice(piece.start, piece.end + (question ? 1 : 0)).trim()
    const block = source.slice(start, piece.end + (question ? 1 : 0)).trim()
    const message = question ? '原文在询问该组安排是否仍然有效，请核对后再选择。'
      : cancelled.test(text) ? '原文写有“' + piece.text.trim() + '”，请核对取消范围。本次未默认勾选，已确认的事项保持不变。'
        : '原文写有“' + piece.text.trim() + '”，请核对这组安排是否由你办理。'
    pending.push({ group: items.filter(item => starts.get(item) === start && item.stage === last.stage),
      start, end, boundary: piece.start, quote: block.length > 500 ? statement : block, message })
  }
  function bind(items: ScopedAction[]) {
    for (const { group, start, end, boundary, quote, message } of pending) {
      const last = group.at(-1)
      if (!last || !items.includes(last)) continue
      const cursor = last.materials.length ? requirementEnd(last, source, start, end) ?? end : end
      if (!/^[ \t]*(?:[，,。；;！!][ \t]*(?:\r?\n)?|\r?\n)[ \t]*$/u.test(source.slice(cursor, boundary))) continue
      for (const item of group) {
        if (items.includes(item)) item.reviewWithdrawal = { deliveryQuote: quote }
      }
      notes.push({ field: last.kind === 'task' ? '提交要求' : undefined, quote, message })
    }
  }
  return { track: (item: ScopedAction, sentence: number) => starts.set(item, sentence), collect, bind }
}
