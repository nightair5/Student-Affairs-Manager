import { useMemo, type ReactNode } from 'react'
import { pendingDay } from '../recognition/completeDay'
import type { ExtractionDraft } from '../types'
import { DayScheduleEditor } from './DayScheduleEditor'

interface Props {
  draft: ExtractionDraft
  source: string
  busy: boolean
  add: (draft: ExtractionDraft, source: string, month: string) => void
  children: ReactNode
  review: () => void
}

export default function CompleteDay({ draft, source, busy, add, review, children }: Props) {
  const schedule = useMemo(() => pendingDay(draft, source), [draft, source])
  if (!schedule) return children
  return <>
    {draft.recognitionResult?.ambiguities.some(note => note.field.endsWith('渠道')) &&
      <p>提交渠道还需核对，不影响添加时间。可在下方查看原文。</p>}
    <DayScheduleEditor direct draft={draft} sourceText={source} schedule={schedule}
      confirming={busy} onApply={month => add(draft, source, month)} />
    <button type="button" className="text-button" disabled={busy} onClick={review}>逐项查看或修改</button>
  </>
}
