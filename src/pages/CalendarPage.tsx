import { preparationTexts, type Preparations } from '../lib/actionTimeline'
import { calendarPoint } from '../lib/calendarEvents'
import { shortDay } from '../lib/scheduleRows'
import { taskChannels } from '../lib/taskChannels'
import { useTaskClock } from '../lib/useTaskClock'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Clock3, Lightbulb, Plus, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { buildMonthCells, localDateKey } from '../lib/calendar'
import { agendaTime, buildCalendarAgenda, summarizeAgendaDay, type AgendaEntry } from '../lib/calendarEvents'
import { findSuggestedWorkSlots } from '../lib/scheduling'
import { formatDuration } from '../lib/taskLogic'
import type { CourseBlock, Event, Task } from '../types'

interface CalendarPageProps {
  initialDay?: string
  tasks: Task[]
  events?: Event[]
  preparations?: Preparations
  removedEvents?: Event[]
  onRemoveEvent?: (event: Event) => void
  onRestoreEvent?: (event: Event) => void
  busy?: boolean
  venueChecks?: ReadonlyMap<string, string>
  eventNotes?: ReadonlyMap<string, string>
  stageLabels?: ReadonlyMap<string, string>
  channelsByMaterial?: ReadonlyMap<string, string>
  courseBlocks: CourseBlock[]
  onOpenTask: (task: Task) => void
  onAddCourseBlock: (block: CourseBlock) => void
  onRemoveCourseBlock: (blockId: string) => void
}

const slotStart = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const slotEnd = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

const weekdays: Array<{ value: CourseBlock['weekday']; label: string }> = [
  { value: 1, label: '周一' },
  { value: 2, label: '周二' },
  { value: 3, label: '周三' },
  { value: 4, label: '周四' },
  { value: 5, label: '周五' },
  { value: 6, label: '周六' },
  { value: 7, label: '周日' },
]

function monthLabel(value: Date): string {
  return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long' }).format(value)
}

function dayLabel(dateKey: string): string {
  return new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' })
    .format(new Date(`${dateKey}T12:00`))
}

function EventAgendaItem({ item, date, stage, note, venueCheck }: { venueCheck?: string; note?: string; stage?: string; item: Extract<AgendaEntry, { kind: 'event' }>; date: string }) {
  const { event, start, end } = item
  const from = dayLabel(start.dateKey) + (start.time ? ' ' + start.time : '')
  const until = end && (end.dateKey === start.dateKey && end.time
    ? end.time
    : dayLabel(end.dateKey) + (end.time ? ' ' + end.time : ''))
  return (
    <details>
      <summary className="agenda-item">
        <span className="agenda-time">{agendaTime(item, date)}</span>
        <span className="agenda-copy">
          <strong>{stage && stage + ' · '}{event.title}</strong>
          <small>{start.dateKey < date ? '跨日活动' : '活动'} · {from}{until && ' 至 ' + until}</small>
          {event.location && <small>{event.location}</small>}
          {!event.location && venueCheck && <small className="event-material-note">{venueCheck}</small>}
          {note && <small className="event-material-note">原文提醒“{note}”</small>}
        </span>
        <ChevronDown size={14} aria-hidden="true" />
      </summary>
      <p className="calendar-agenda-more">{event.description || event.title}</p>
    </details>
  )
}

export function CalendarPage({ initialDay, tasks, events, preparations, removedEvents, onRemoveEvent, onRestoreEvent, busy, stageLabels, channelsByMaterial, eventNotes, venueChecks, courseBlocks, onOpenTask, onAddCourseBlock, onRemoveCourseBlock }: CalendarPageProps) {
  const today = useTaskClock()
  const taskById = useMemo(() => new Map(tasks.map(task => [task.id, task])), [tasks])
  const [viewDate, setViewDate] = useState(() => initialDay ? new Date(initialDay.slice(0, 7) + '-01T12:00') : new Date(today.getFullYear(), today.getMonth(), 1))
  const [selectedDateKey, setSelectedDateKey] = useState(() => initialDay ?? localDateKey(today))
  const agenda = useRef<HTMLElement>(null)
  useEffect(() => {
    if (initialDay) agenda.current?.scrollIntoView({ block: 'nearest' })
  }, [initialDay])
  const [courseTitle, setCourseTitle] = useState('')
  const [courseWeekday, setCourseWeekday] = useState<CourseBlock['weekday']>(1)
  const [courseStart, setCourseStart] = useState('08:00')
  const [courseEnd, setCourseEnd] = useState('10:00')
  const monthCells = useMemo(() => buildMonthCells(viewDate), [viewDate])
  const { entries, byDate } = useMemo(
    () => buildCalendarAgenda(tasks, events ?? [], monthCells.map(cell => cell.dateKey)),
    [tasks, events, monthCells],
  )
  const selected = byDate.get(selectedDateKey)
  const todayKey = localDateKey(today)
  const agendaItems = selected ?? entries.filter(item => item.kind === 'event'
    ? item.start.dateKey >= todayKey
    : item.task.status !== '已完成').slice(0, 5)
  const agendaTitle = selected ? `${dayLabel(selectedDateKey)} · ${selected.length} 项` : '近期安排'
  const suggestions = useMemo(() => findSuggestedWorkSlots(tasks, courseBlocks, events ?? [], today),
    [tasks, courseBlocks, events, today])
  const courseError = courseStart && courseEnd && courseStart >= courseEnd ? '结束时间须晚于开始时间。'
    : courseTitle && !courseTitle.trim() ? '请填写课程名称。' : ''

  const changeMonth = (offset: number) => {
    const next = new Date(viewDate.getFullYear(), viewDate.getMonth() + offset, 1)
    setViewDate(next)
    setSelectedDateKey(localDateKey(next))
  }

  const addCourse = (event: FormEvent) => {
    event.preventDefault()
    if (!courseTitle.trim() || !courseStart || !courseEnd || courseError) return
    onAddCourseBlock({
      id: `course-${Date.now()}`,
      title: courseTitle.trim(),
      weekday: courseWeekday,
      startTime: courseStart,
      endTime: courseEnd,
      createdAt: new Date().toISOString(),
    })
    setCourseTitle('')
  }

  return (
    <main className="page calendar-page">
      <header className="page-header calendar-page-header">
        <div><span className="eyebrow">截止与活动安排</span><h1>日历</h1><p>选择日期，查看当天的任务和已确认活动。</p></div>
        <div className="legend"><span><i className="legend-dot deadline" />格内为行动摘要</span><span><i className="legend-dot start" />当前选中</span></div>
      </header>

      <div className="calendar-layout">
        <section className="calendar-card" aria-label={`${monthLabel(viewDate)}日历`}>
          <div className="calendar-toolbar">
            <button className="icon-button" type="button" onClick={() => changeMonth(-1)} aria-label="查看上个月"><ChevronLeft size={19} /></button>
            <strong>{monthLabel(viewDate)}</strong>
            <button className="icon-button" type="button" onClick={() => changeMonth(1)} aria-label="查看下个月"><ChevronRight size={19} /></button>
          </div>
          <div className="calendar-weekdays">{['一', '二', '三', '四', '五', '六', '日'].map((day) => <span key={day}>周{day}</span>)}</div>
          <div className="calendar-grid">
            {monthCells.map((cell) => {
              const summary = summarizeAgendaDay(byDate.get(cell.dateKey) ?? [], cell.dateKey, tasks, today)
              const selected = cell.dateKey === selectedDateKey
              const className = [
                'calendar-day',
                !cell.inMonth && 'muted',
                summary && 'has-event',
                summary?.riskCount && 'has-risk',
                selected && 'selected',
                cell.isToday && 'today',
              ].filter(Boolean).join(' ')
              const accessibleSummary = summary
                ? `${summary.total} 项，${summary.headline}，${summary.timeLabel}`
                : '无事项'
              return <button key={cell.dateKey} className={className} type="button" onClick={() => summary && setSelectedDateKey(cell.dateKey)} disabled={!summary} aria-pressed={selected && !!summary} aria-label={`${dayLabel(cell.dateKey)}，${accessibleSummary}`}>
                <span className="calendar-date"><strong>{cell.day}</strong>{cell.isToday && <em>今天</em>}</span>
                {summary
                  ? <span className="calendar-day-summary">
                      <strong className="calendar-summary-full">{summary.headline}</strong>
                      <strong className="calendar-summary-compact">{summary.compactHeadline}</strong>
                      <small className="calendar-meta-full">{summary.active ? `${summary.timeLabel} · ${summary.total} 项` : `${summary.completed} 项已完成`}</small>
                      <small className="calendar-meta-compact">{summary.active ? `${summary.timeLabel}·${summary.total}项` : `${summary.completed}项完成`}</small>
                      {summary.riskCount > 0 && <em>{summary.riskCount} 项需留意</em>}
                    </span>
                  : <span className="calendar-day-empty">—</span>}
              </button>
            })}
          </div>
        </section>

        <aside className="calendar-agenda" ref={agenda}>
          <div className="section-heading compact"><div><span className="section-index">DETAIL</span><h2>{agendaTitle}</h2></div><CalendarDays size={20} /></div>
          {agendaItems.length
            ? agendaItems.map(item => {
                if (item.kind === 'event') {
                  const { event } = item
                  const prep = preparations?.get(event.id)
                  const { notes, pendingInstructions } = preparationTexts(prep)
                  const note = eventNotes?.get(event.id)?.trim()
                  const extraNote = note && !notes.includes(note) && !pendingInstructions.includes(note) ? note : undefined
                  return <div className="agenda-event" key={event.id} data-event-id={event.id}>
                    <EventAgendaItem item={item} date={selected ? selectedDateKey : item.start.dateKey}
                      venueCheck={venueChecks?.get(event.id)} note={extraNote}
                      stage={stageLabels?.get(event.id)} />
                    {prep && <div className="agenda-preparation">
                      <strong>需要准备</strong>
                      {prep.taskIds.map(id => {
                        const task = taskById.get(id)
                        return task && <button key={id} type="button" onClick={() => onOpenTask(task)}>
                          {task.title} · {task.status}
                        </button>
                      })}
                      {pendingInstructions.map(text => <span key={text}><strong>待核对</strong> · {text}</span>)}
                      {notes.map(text => <span key={text}>{text}</span>)}
                    </div>}
                    {onRemoveEvent && <button className="text-button event-remove" type="button"
                      aria-label={'删除活动 ' + event.title} onClick={() => onRemoveEvent(event)} disabled={busy}>
                      <Trash2 size={15} />删除活动
                    </button>}
                  </div>
                }
                const { task } = item
                const destination = taskChannels(task, channelsByMaterial)
                return <button className="agenda-item" key={task.id} type="button" onClick={() => onOpenTask(task)}>
                  <span className="agenda-time">{agendaTime(item, item.start.dateKey)}</span>
                  <span className="agenda-copy">
                    <strong>{stageLabels?.has(task.id) && stageLabels.get(task.id) + ' · '}{task.title}</strong>
                    {destination && <small className="task-channel">{destination}</small>}
                    <small><Clock3 size={13} />{!selected && dayLabel(item.start.dateKey) + ' · '}预计 {formatDuration(task.estimatedMinutes)} · {task.status}</small>
                  </span>
                </button>
              })
            : <div className="calendar-empty-agenda"><strong>近期没有安排</strong><p>已确认的任务和活动会出现在对应日期。</p></div>}
          {!!removedEvents?.length && onRestoreEvent && <details className="removed-events">
            <summary>已删除的活动（{removedEvents.length}）</summary>
            {removedEvents.map(event => {
              const start = calendarPoint(event.startAt, Intl.DateTimeFormat().resolvedOptions().timeZone)
              return <div key={event.id}>
                <span>{event.title}{start && <small>{shortDay(start.dateKey)} {start.time}</small>}</span>
                <button type="button" className="text-button" aria-label={'恢复活动 ' + event.title}
                  onClick={() => onRestoreEvent(event)} disabled={busy}>恢复</button>
              </div>
            })}
          </details>}
          <div className="agenda-tip"><Lightbulb size={18} /><p>点击任务可查看详情，展开活动可查看说明。</p></div>
        </aside>
      </div>

      <section className="schedule-section" aria-labelledby="schedule-title">
        <div className="section-heading"><div><span className="section-index">PLAN</span><h2 id="schedule-title">课程表避让</h2><p>结合已录入的固定课程和已确认活动，在每天 08:00–22:00 建议开工时间。</p></div><CalendarDays size={20} /></div>
        <div className="schedule-grid">
          <div className="course-panel">
            <form className="course-form" onSubmit={addCourse}>
              <label className="field"><span>课程名称</span><input value={courseTitle} onChange={(event) => setCourseTitle(event.target.value)} placeholder="例如：传播学专题" required /></label>
              <label className="field"><span>星期</span><select value={courseWeekday} onChange={(event) => setCourseWeekday(Number(event.target.value) as CourseBlock['weekday'])}>{weekdays.map((day) => <option key={day.value} value={day.value}>{day.label}</option>)}</select></label>
              <label className="field"><span>开始</span><input type="time" value={courseStart} onChange={(event) => setCourseStart(event.target.value)} required /></label>
              <label className="field"><span>结束</span><input type="time" value={courseEnd} onChange={(event) => setCourseEnd(event.target.value)} required /></label>
              <button className="secondary-button" type="submit" disabled={!!courseError}><Plus size={15} />添加课程</button>
              {courseError && <p className="inline-error" role="alert">{courseError}</p>}
            </form>
            <div className="course-list">{courseBlocks.length ? courseBlocks.map((block) => <div className="course-item" key={block.id}><span><strong>{block.title}</strong><small>{weekdays.find((day) => day.value === block.weekday)?.label} · {block.startTime}–{block.endTime}</small></span><button className="icon-button" type="button" aria-label={`删除课程 ${block.title}`} onClick={() => onRemoveCourseBlock(block.id)}><Trash2 size={15} /></button></div>) : <p className="muted-copy">尚未录入固定课程。添加后会重新计算建议时段。</p>}</div>
          </div>
          <div className="work-slot-panel">
            <h3>建议开工时段</h3>
            <p className="muted-copy">只查看未来 14 天，每次至少预留 30 分钟。建议不会写入系统日历。</p>
            {suggestions.length ? suggestions.map(({ task, slot }) => {
              const destination = taskChannels(task, channelsByMaterial)
              return <button type="button" className="work-slot" key={task.id} onClick={() => onOpenTask(task)}>
                <span>
                  <strong>{stageLabels?.has(task.id) && stageLabels.get(task.id) + ' · '}{task.title}</strong>
                  {destination && <small className="task-channel">{destination}</small>}
                  <small>{slotStart.format(new Date(slot.start))}–{slotEnd.format(new Date(slot.end))} <span>预计 {formatDuration(task.estimatedMinutes)}</span></small>
                </span>
                <em>{slot.reason}</em>
              </button>
            }) : <p className="muted-copy">近期没有合适的连续空档。请核对未完成任务的日期、耗时和前置事项。</p>}
          </div>
        </div>
      </section>
    </main>
  )
}
