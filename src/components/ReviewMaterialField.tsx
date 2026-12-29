import { useId, type RefObject } from 'react'
import type { DraftItem } from '../types'
import type { createMaterialEditor, MaterialInput } from './reviewMaterialInput'

interface Props {
  item: DraftItem
  input: MaterialInput | null
  inputRef: RefObject<HTMLInputElement>
  editor: ReturnType<typeof createMaterialEditor>
  apply: () => void
  decide: (choice: 'rename' | 'replace') => void
}

export function ReviewMaterialField({ item, input, inputRef, editor, apply, decide }: Props) {
  const id = useId()
  const errorId = id + '-error'
  const pending = input?.pending
  const promptId = id + '-prompt'
  const hintId = id + '-hint'
  const editing = input && !input.error && !pending && !input.submitted
    && (input.composing || input.text !== item.suggestion.materials.join('、'))
  const requirements = pending && [
    pending.submissionChannel && '提交至' + pending.submissionChannel,
    ...pending.formatRequirements,
    ...pending.namingRequirements.map(name => '命名为“' + name + '”'),
    pending.quantity != null && pending.quantity + ' 份',
  ].filter(Boolean).join('、')
  return <div className="field span-2 review-material-field">
    <label htmlFor={id}>材料（用逗号或顿号分隔）</label>
    <input id={id} ref={inputRef}
      value={input?.text ?? item.suggestion.materials.join('、')}
      aria-invalid={!!input?.error} aria-describedby={input?.error ? errorId : pending ? promptId : editing ? hintId : undefined}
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
    {editing && <small id={hintId} role="status">材料修改尚未保存。输入完成后按回车或移出输入框。</small>}
    {pending && <fieldset className="material-decision">
      <legend>“{pending.oldName}”改为“{pending.newName}”</legend>
      <div id={promptId} role="status">
        {requirements && <div>原要求为{requirements}。</div>}
        仅改名会保留原文依据。换成新材料后，原要求和依据不再关联这份材料。任务名称和截止时间不变。
      </div>
      <button type="button" className="secondary-button" onClick={() => decide('rename')}>仅改名，保留原要求</button>
      <button type="button" className="secondary-button" onClick={() => decide('replace')}>换成新材料，不沿用原要求</button>
    </fieldset>}
    {input?.error && <span className="inline-error" id={errorId} role="alert">{input.error}</span>}
    {(input?.error || pending) && <button type="button" className="text-button"
      onClick={() => { editor.discard(); inputRef.current?.focus() }}>放弃本次输入</button>}
  </div>
}
