import type { MaterialRename, inspectMaterialRename } from '../recognition/materialRename'
import type { draftItemActions } from './draftItemActions'
import type { ExtractionDraft } from '../types'

export type MaterialIntent = 'close' | 'all' | { id: string }
export interface MaterialInput {
  itemId: string
  text: string
  composing: boolean
  error: string
  pending?: MaterialRename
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
function namesFrom(text: string) {
  return text.trim() ? text.split(/[，,、]/u).map(name => name.trim()) : []
}

export function createMaterialEditor(render: (value: MaterialInput | null) => void, inspect?: typeof inspectMaterialRename) {
  let input: MaterialInput | null = null
  // This guard covers the interval before a material edit becomes a draft
  // write, including composition and the rename/replace decision. The write
  // queue owns a different listener and outlives this panel.
  let page: EventTarget | undefined
  const warn = (event: Event) => event.preventDefault()
  function show(next: MaterialInput | null) {
    if (next && !input) page?.addEventListener('beforeunload', warn)
    if (!next && input) page?.removeEventListener('beforeunload', warn)
    input = next
    render(next)
  }
  return {
    watch(target: EventTarget) {
      page = target
      if (input) target.addEventListener('beforeunload', warn)
      return () => {
        target.removeEventListener('beforeunload', warn)
        if (page === target) page = undefined
      }
    },
    change(itemId: string, text: string, composing = input?.composing ?? false) {
      show({ itemId, text, composing, error: '' })
    },
    discard() { show(null) },
    decide(choice: 'rename' | 'replace', save: ReturnType<typeof draftItemActions>['onMaterialDecision']) {
      if (!input?.pending) return
      const { itemId, text, pending } = input
      const names = [...new Set(namesFrom(text))]
      const accepted = save(pending, names, choice)
      show(accepted ? { itemId, text, composing: false, error: '', submitted: names }
        : { itemId, text, composing: false, error: '材料要求已变动或超出可保存的数量。请重新核对，或放弃本次输入。' })
    },
    apply(draft: ExtractionDraft, update: (id: string, patch: { materials: string[] }) => boolean, intent?: MaterialIntent) {
      if (!input) return true
      if (input.composing || input.pending) return false
      if (input.submitted) {
        if (!input.intent && matches(draft, input.itemId, input.submitted)) {
          show(null)
          return true
        }
        if (intent && !input.intent) show({ ...input, intent })
        return false
      }
      const names = namesFrom(input.text)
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
      const pending = inspect?.(draft, input.itemId, materials)
      if (pending) {
        show({ ...input, pending })
        return false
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
