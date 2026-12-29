import type { ExtractionDraft } from '../types'

export type MaterialIntent = 'close' | 'all' | { id: string }
export interface MaterialInput {
  itemId: string
  text: string
  composing: boolean
  error: string
  submitted?: string[]
  intent?: MaterialIntent
}

export function materialInputError(names: string[]) {
  if (names.some(name => !name.trim())) return '材料名称不能为空，请补全名称或删除多余的分隔符。'
  if (names.length > 20 || names.some(name => name.length > 100)) return '每个任务最多保留 20 项材料，每个名称不超过 100 字。'
  return ''
}

function matches(draft: ExtractionDraft, id: string, names: string[]) {
  const item = draft.items.find(item => item.id === id && item.status === '待确认')
  return !!item && JSON.stringify(item.suggestion.materials) === JSON.stringify(names)
}

// Blur and a button press can observe the same render. Keep one edit in flight
// and pass only the intended action to the render that actually owns the edit.
export function createMaterialEditor(render: (value: MaterialInput | null) => void) {
  let input: MaterialInput | null = null
  function show(next: MaterialInput | null) {
    input = next
    render(next)
  }
  return {
    change(itemId: string, text: string, composing = input?.composing ?? false) {
      show({ itemId, text, composing, error: '' })
    },
    discard() { show(null) },
    apply(draft: ExtractionDraft, update: (id: string, patch: { materials: string[] }) => boolean, intent?: MaterialIntent) {
      if (!input) return true
      if (input.composing) return false
      if (input.submitted) {
        if (!input.intent && matches(draft, input.itemId, input.submitted)) {
          show(null)
          return true
        }
        if (intent && !input.intent) show({ ...input, intent })
        return false
      }
      const names = input.text.trim() ? input.text.split(/[，,、]/u).map(name => name.trim()) : []
      const error = materialInputError(names)
      if (error || input.error) {
        if (!input.error) show({ ...input, error })
        return false
      }
      const materials = [...new Set(names)]
      if (matches(draft, input.itemId, materials)) {
        show(null)
        return true
      }
      const accepted = update(input.itemId, { materials })
      show(accepted ? { ...input, submitted: materials, intent }
        : { ...input, error: '材料修改未保存，请减少材料数量或放弃本次输入。' })
      return false
    },
    resume(rendered: MaterialInput | null, draft: ExtractionDraft) {
      if (input !== rendered || !input?.submitted) return
      if (!matches(draft, input.itemId, input.submitted)) {
        show({ itemId: input.itemId, text: input.text, composing: false, error: '材料修改未保存，请核对后重试。' })
        return
      }
      const intent = input.intent
      show(null)
      return intent
    },
  }
}
