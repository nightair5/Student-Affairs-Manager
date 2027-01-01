import { CalendarDays, CheckCircle2, ChevronRight, Copy, Trash2, Undo2 } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { DirectScheduleBatch } from '../domain/v2/directScheduleUndo'
import { findSuggestedWorkSlots } from '../lib/scheduling'
import { scheduleRows, scheduleText, shortDay } from '../lib/scheduleRows'
import { localDateKey } from '../lib/calendar'
import { useTaskClock } from '../lib/useTaskClock'
import type { Preparations } from '../lib/actionTimeline'
import { reviewTaskTimePoints } from '../recognition/reviewFacts'
import { pendingEvents } from '../recognition/eventDisposition'
import type { CourseBlock, Event, ExtractionDraft, RecognitionFeedbackRecord, Source, Task } from '../types'

interface ResultsProps {
  batches: DirectScheduleBatch[]
  receipt: { draftId: string; message: string } | null
  tasks: Task[]
  events: Event[]
  activeEvents: Event[]
  preparations: Preparations
  onRemoveEvent: (event: Event) => void
  drafts: ExtractionDraft[]
  sources: Source[]
  feedback: RecognitionFeedbackRecord[]
  courses: CourseBlock[]
  busy: boolean
  onOpenTask: (task: Task) => void
  onCalendar: (day: string) => void
  onUndo: (draftId: string) => void
  onReview: (draftId: string) => void
  onCompleteDay?: (draft: ExtractionDraft, source: string, month: string) => void
}

const CompleteDay = lazy(() => import('./CompleteDay').catch(() => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
})))

const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function ScheduleResults(props: ResultsProps) {
  const { batches, receipt, tasks, events, activeEvents, drafts, courses, sources, feedback, busy } = props
  const now = useTaskClock()
  const [previous, setPrevious] = useState<{ id: string; receipt: ResultsProps['receipt'] }>()
  const section = useRef<HTMLElement>(null)
  const [copy, setCopy] = useState<{ id: string; text: string }>()
  const current = (previous?.receipt === receipt ? previous?.id : undefined) ?? receipt?.draftId ?? batches[0]?.draftId
  const draft = drafts.find(item => item.id === current)
  const batch = batches.find(item => item.draftId === current)
  const { preparations } = props
  const rows = useMemo(() => {
    if (!batch) return []
    const linked = new Map<string, string>()
    for (const event of activeEvents) {
      for (const id of preparations.get(event.id)?.taskIds ?? []) linked.set(id, event.title)
    }
    return scheduleRows(batch, tasks, activeEvents).map(row => {
      const activity = linked.get(row.id)
      if (!activity || row.start) return { ...row, preparation: false }
      return { ...row, preparation: true, day: '随活动准备', note: activity + (row.note ? ' · ' + row.note : '') }
    })
  }, [batch, tasks, activeEvents, preparations])
  const slots = useMemo(() => rows.some(row => row.task)
    ? findSuggestedWorkSlots(tasks, courses, activeEvents, now) : [], [rows, tasks, courses, activeEvents, now])
  useEffect(() => {
    if (!receipt) return
    section.current?.focus({ preventScroll: true })
    section.current?.scrollIntoView({ block: 'nearest' })
  }, [receipt])
  const titles = useMemo(() => new Map([...tasks, ...activeEvents].map(item => [item.id, item.title])), [tasks, activeEvents])
  if (!draft) return null
  const result = draft.recognitionResult
  const remaining = draft.workflowStatus === 'archived' ? [] : [
    ...draft.items.filter(item => item.status === '待确认').map(item => ({
      id: item.id, title: item.suggestion.title,
      raw: result && reviewTaskTimePoints(result, item.suggestion.id).map(time => time.rawText).join('、'),
    })),
    ...pendingEvents(draft, events, feedback).map(event => ({
      id: event.tempId, title: event.title,
      raw: result?.timePoints.find(time => time.tempId === event.startTimePointTempId)?.rawText,
    })),
  ]
  const source = sources.find(item => item.id === draft.sourceId)
  const firstDate = rows.find(item => item.start)?.start?.dateKey
  const addedTasks = rows.filter(row => row.task).length
  const addedEvents = rows.length - addedTasks
  const removedCount = (batch?.eventIds.length ?? 0) - addedEvents
  const summary = [addedTasks && addedTasks + ' 项待办', addedEvents && addedEvents + ' 场活动'].filter(Boolean).join('、')
  const latest = receipt?.draftId === current
  const method = draft.modelName === 'manual-entry' ? '手动录入' : draft.modelName === 'deepseek-v4-flash' ? 'DeepSeek 整理' : '本机整理'
  const copySchedule = async () => {
    try {
      await navigator.clipboard.writeText(scheduleText(rows))
      setCopy({ id: draft.id, text: '日程已复制' })
    } catch {
      setCopy({ id: draft.id, text: '无法访问剪贴板，可选择上方文字复制。' })
    }
  }

  const openReview = () => props.onReview(draft.id)
  const pendingList = <>
    <button type="button" className="schedule-remaining text-button" disabled={busy}
      onClick={openReview}>{rows.length ? '另有 ' : ''}{remaining.length} 项未添加，按需补充<ChevronRight size={15} /></button>
    {remaining.map(item => <p key={item.id}>{item.raw && <span>{item.raw} · </span>}{item.title}</p>)}
  </>
  return <section className="schedule-result" aria-label="整理结果" tabIndex={-1} ref={section}>
    <header>
      <div>
        <span className="schedule-caption">{latest ? '本次整理' : '整理记录'} · {method}</span>
        <h2 role="status">{rows.length > 0 && <CheckCircle2 size={20} />}
          {rows.length ? '已添加 ' + summary : remaining.length ? '以下安排尚未加入' : removedCount ? '活动已删除，可在日历恢复' : '已保存通知原文'}</h2>
      </div>
      {firstDate && <button className="text-button" type="button" onClick={() => props.onCalendar(firstDate)}>
        <CalendarDays size={16} />查看日历
      </button>}
    </header>
    {latest && receipt.message && <p className="schedule-hint">{receipt.message}</p>}
    <ol className="schedule-lines">
      {rows.map(row => {
        const task = row.task
        const event = !task && activeEvents.find(item => item.id === row.id)
        const slot = task && !task.snoozedUntil && slots.find(item => item.task.id === task.id)?.slot
        return <li key={row.id}>
          <div className="schedule-when"><strong>{row.day}</strong><span>{row.clock}</span></div>
          <div className="schedule-entry">
            <div className="schedule-what">
              <button type="button" onClick={() => task ? props.onOpenTask(task) : row.start && props.onCalendar(row.start.dateKey)}>
                <span>{row.label}</span><strong>{row.title}</strong><ChevronRight size={15} />
              </button>
              {row.note && <small>{!task ? '地点 · ' : row.preparation ? '活动 · ' : '材料 · '}{row.note}</small>}
              {slot && <small>建议开工 · {shortDay(localDateKey(slot.start))} {clock.format(new Date(slot.start))} – {clock.format(new Date(slot.end))}</small>}
            </div>
            {event && <button type="button" className="icon-button event-remove" aria-label={'从本次日程删除活动 ' + event.title}
              title="只删除这场活动" disabled={busy} onClick={() => props.onRemoveEvent(event)}><Trash2 size={16} /></button>}
          </div>
        </li>
      })}
    </ol>
    {removedCount > 0 && rows.length > 0 && <p className="schedule-hint">{removedCount} 场活动已删除，可在日历恢复。</p>}
    {remaining.length > 0 && <div className="schedule-unresolved">
      {latest && !batch && draft.items.length > 1 && props.onCompleteDay && source?.rawText
        ? <Suspense fallback={pendingList}>
          <CompleteDay key={draft.id + draft.updatedAt} draft={draft} source={source.rawText} busy={busy}
            add={props.onCompleteDay} review={openReview}>{pendingList}</CompleteDay>
        </Suspense>
        : pendingList}
    </div>}
    <footer>
      {rows.length > 0 && <button className="text-button" type="button" onClick={() => void copySchedule()}><Copy size={15} />复制日程</button>}
      {batch && !batch.eventAdjusted && !removedCount && <button className="text-button" type="button" disabled={busy} onClick={() => props.onUndo(draft.id)}><Undo2 size={15} />撤销本次添加</button>}
      {(batches.length > 1 || (!batch && batches.length > 0)) &&
        <select aria-label="查看其他整理记录" value={current} onChange={e => { setPrevious({ id: e.target.value, receipt }); setCopy(undefined) }}>
          {receipt && !batches.some(item => item.draftId === receipt.draftId) && <option value={receipt.draftId}>本次通知</option>}
          {batches.map((item, index) => {
            const first = titles.get(item.taskIds[0]) ?? titles.get(item.eventIds[0])
            return <option key={item.draftId} value={item.draftId}>
              {index === 0 ? '最近一次' : '记录 ' + (batches.length - index)} · {first?.slice(0, 20) || '通知'}
            </option>
          })}
        </select>}
    </footer>
    {copy?.id === current && <small role="status">{copy?.text}</small>}
    {source && <details key={draft.id}><summary>查看通知原文</summary><p>{source.rawText || source.content || source.contentPreview}</p></details>}
  </section>
}
