import { useId, type RefObject } from 'react'
import type { DraftItem } from '../types'
import type { createMaterialEditor, MaterialInput } from './reviewMaterialInput'

interface Props {
  item: DraftItem
  input: MaterialInput | null
  inputRef: RefObject<HTMLInputElement>
  editor: ReturnType<typeof createMaterialEditor>
  apply: () => void
}

export function ReviewMaterialField({ item, input, inputRef, editor, apply }: Props) {
  const id = useId()
  const errorId = id + '-error'
  return <div className="field span-2 review-material-field">
    <label htmlFor={id}>材料（用逗号或顿号分隔）</label>
    <input id={id} ref={inputRef}
      value={input?.text ?? item.suggestion.materials.join('、')}
      aria-invalid={!!input?.error} aria-describedby={input?.error ? errorId : undefined}
      onChange={event => editor.change(item.id, event.currentTarget.value)}
      onCompositionStart={event => editor.change(item.id, event.currentTarget.value, true)}
      onCompositionEnd={event => {
        editor.change(item.id, event.currentTarget.value, false)
        if (event.currentTarget !== document.activeElement) apply()
      }}
      onBlur={apply}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || input?.composing) {
          event.stopPropagation()
        } else if (event.key === 'Enter') {
          event.preventDefault()
          apply()
        }
      }} />
    {input?.error && <>
      <span className="inline-error" id={errorId} role="alert">{input.error}</span>
      <button type="button" className="text-button"
        onClick={() => { editor.discard(); inputRef.current?.focus() }}>放弃本次输入</button>
    </>}
  </div>
}
