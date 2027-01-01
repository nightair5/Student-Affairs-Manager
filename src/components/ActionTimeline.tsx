import { useId, useMemo } from 'react'
import {
  AlarmClock, ArrowRight, ArrowUpRight, CalendarDays, CheckCircle2,
  ListChecks, MapPin, Pin, Play, Trash2,
} from 'lucide-react'
import { buildActionTimeline, type Preparations, type TimelineEvent, type TimelineTask } from '../lib/actionTimeline'
import { localDateKey } from '../lib/calendar'
import { isMaterialSatisfied } from '../lib/domainEntities'
import { shortDay } from '../lib/scheduleRows'
import { taskChannels } from '../lib/taskChannels'
import { formatDeadline, formatDeadlineDistance, formatDuration } from '../lib/taskLogic'
import { addDateOnlyDays } from '../lib/timeSemantics'
import type { Event, Project, Task } from '../types'
import '../timeline.css'

interface TimelineProps {
  now?: Date
  tasks: Task[]
  events: Event[]
  preparations: Preparations
  projects: Project[]
  stageLabels?: ReadonlyMap<string, string>
  channelsByMaterial?: ReadonlyMap<string, string>
  onOpenTask: (task: Task) => void
  onCalendar: (day: string) => void
  onRemoveEvent: (event: Event) => void
  onCompleteTask: (id: string) => void
  onStartTask: (id: string) => void
  onSnoozeTask: (id: string) => void
  onTogglePinTask: (id: string) => void
  onShowTasks: () => void
  busy: boolean
}

interface RowProps {
  controls: TimelineProps
  now: Date
}

function TaskRow({ item, controls, now, preparation }: RowProps & { item: TimelineTask; preparation?: boolean }) {
  const { task, priority, point, focus } = item
  const { busy, onOpenTask, onStartTask, onSnoozeTask, onTogglePinTask, onCompleteTask } = controls
  const project = controls.projects.find(p => p.id === task.projectId)
  const stage = controls.stageLabels?.get(task.id) ?? project?.milestones.find(m => m.id === task.milestoneId)?.title
  const channel = taskChannels(task, controls.channelsByMaterial)
  const descriptionId = useId()
  const channelId = channel ? descriptionId : undefined
  const complete = task.status === '已完成'
  const missing = task.materials.filter(m => !isMaterialSatisfied(m.done, m.status) && !task.title.includes(m.name))
  const overdue = priority.risks.includes('已逾期')
  const urgent = priority.risks.includes('紧急')
  return (
    <article className="task-card timeline-task" data-task-id={task.id} data-state={complete ? 'done' : focus ? 'focus' : 'normal'}>
      <div className="timeline-meta">
        <span className="timeline-kind">{complete ? '已完成' : point ? '截止' : '待办'}</span>
        <strong className={overdue || urgent ? 'tl-risk' : ''}>{point ? formatDeadline(task.deadline, now) : preparation ? '随活动准备' : '未注明日期'}</strong>
        {!complete && point && <span className={overdue || urgent ? 'tl-risk' : ''}>{formatDeadlineDistance(task.deadline, now)}</span>}
        {priority.isPinned ? <b>已置顶</b> : focus && <b>优先做</b>}
        {item.later && <span>{priority.isSnoozed ? '稍后至 ' + formatDeadline(task.snoozedUntil!, now) : '等待前置事项'}</span>}
      </div>
      <div className="timeline-line">
        <button className="task-detail-button timeline-title" type="button" aria-describedby={channelId}
          aria-label={'查看 ' + task.title + ' 详情'} onClick={() => onOpenTask(task)}>
          {task.title}<ArrowUpRight size={16} />
        </button>
        {!complete && <button className="complete-button" type="button" disabled={busy} aria-describedby={channelId}
          aria-label={'标记完成 ' + task.title} onClick={() => onCompleteTask(task.id)}>
          <CheckCircle2 size={18} />标记完成
        </button>}
      </div>
      {channel && <p id={channelId} className="timeline-channel">{channel}</p>}
      {!complete && <>
        <div className="timeline-summary">
          {task.status === '进行中' && <b>进行中</b>}
          {project && <span>{project.title}</span>}
          {stage && <span>{stage}</span>}
          <span>预计 {formatDuration(task.estimatedMinutes)}</span>
          {priority.risks.filter(risk => risk !== '已逾期' && (risk !== '待确认' || !!point))
            .map(risk => <strong key={risk} className="tl-risk">{risk === '缺材料' ? '材料待备' : risk}</strong>)}
          {priority.risks.length === 0 && <span>节奏正常</span>}
        </div>
        {missing.length > 0 && <p>待备材料 · {missing.map(m => m.name).join('、')}</p>}
        {task.nextAction && task.nextAction !== task.title && <p>下一步 · {task.nextAction}</p>}
        <div className="timeline-actions" role="group" aria-label={task.title + ' 快速操作'}>
          {task.status === '待开始' && <button type="button" disabled={busy} aria-describedby={channelId}
            onClick={() => onStartTask(task.id)}><Play size={14} />开始</button>}
          <button type="button" disabled={busy} aria-describedby={channelId} onClick={() => onSnoozeTask(task.id)}>
            <AlarmClock size={15} />{priority.isPinned ? '取消置顶并稍后' : '稍后'}
          </button>
          <button type="button" aria-pressed={priority.isPinned} disabled={busy} aria-describedby={channelId}
            onClick={() => onTogglePinTask(task.id)}><Pin size={14} />{priority.isPinned ? '取消置顶' : '置顶'}</button>
        </div>
      </>}
    </article>
  )
}

function EventRow({ item, now, controls }: RowProps & { item: TimelineEvent }) {
  const { event, point, end, tasks, notes, pendingInstructions, firstPrep, near, ongoing } = item
  const pending = tasks.filter(member => member.task.status !== '已完成').length
  const hasInstructions = notes.length > 0 || pendingInstructions.length > 0
  const location = event.location?.replace(/^到(?=.{2,}(?:厅|楼|室|馆|场|中心|校区))/u, '')
  const until = end && [end.dateKey === point?.dateKey ? '' : shortDay(end.dateKey), end.time].filter(Boolean).join(' ')
  return (
    <section className="timeline-event" aria-label={event.title} data-event-id={event.id}>
      <div className="timeline-meta">
        {firstPrep && <b className="tl-prep-label">先准备</b>}
        <span className="timeline-kind">活动</span>
        <strong className={near ? 'tl-risk' : ''}>
          {point ? shortDay(point.dateKey) + ' ' + (point.time ?? '未注明时刻') : '未注明日期'}
          {until && ' – ' + until}
        </strong>
        {near && <b className="tl-risk">三天内</b>}
        {ongoing && <b>跨日活动</b>}
      </div>
      <div className="timeline-line">
        <h4 className="timeline-title">{event.title}</h4>
        <div className="timeline-actions">
          {point && <button type="button" aria-label={'在日历查看 ' + event.title}
            onClick={() => controls.onCalendar(point.dateKey)}><CalendarDays size={16} />看日历</button>}
          <button type="button" className="tl-delete" aria-label={'删除活动 ' + event.title}
            disabled={controls.busy} onClick={() => controls.onRemoveEvent(event)}><Trash2 size={16} />删除</button>
        </div>
      </div>
      {location && <p className="tl-location"><MapPin size={15} />{location}</p>}
      {(tasks.length > 0 || hasInstructions) && <section className="timeline-prep" aria-label="需要准备" data-pending={pending > 0 || hasInstructions}>
        <header><ListChecks size={18} /><strong>需要准备</strong>
          {tasks.length > 0 && <span>已完成 {tasks.length - pending}/{tasks.length}</span>}
        </header>
        {tasks.map(task => <TaskRow key={task.task.id} item={task} now={now} controls={controls} preparation />)}
        {pendingInstructions.map(text => <p key={text}><strong>待核对</strong> · {text}</p>)}
        {notes.length > 0 && <div className="timeline-notes"><strong>参加须知</strong>
          <ul>{notes.map(note => <li key={note}>{note}</li>)}</ul>
        </div>}
      </section>}
    </section>
  )
}

function sectionTitle(key: string, today: string) {
  if (key === 'later') return '稍后再做'
  if (key === 'undated') return '待安排'
  const label = key < today ? '已逾期' : key === today ? '今天'
    : key === addDateOnlyDays(today, 1) ? '明天' : key === addDateOnlyDays(today, 2) ? '后天' : ''
  return [label, shortDay(key)].filter(Boolean).join(' · ')
}

export function ActionTimeline(controls: TimelineProps) {
  const { tasks, events, preparations, onShowTasks } = controls
  const { now = new Date() } = controls
  const today = localDateKey(now)
  const sections = useMemo(() => buildActionTimeline(tasks, events, preparations, now), [tasks, events, preparations, now])
  return (
    <section className="action-timeline" aria-labelledby="timeline-heading">
      <header className="timeline-line">
        <h2 id="timeline-heading">日程时间轴</h2>
        <button type="button" onClick={onShowTasks}>全部待办 <ArrowRight size={16} /></button>
      </header>
      {!sections.some(section => section.key !== 'past') && <p className="timeline-empty">暂无需要处理的日程。</p>}
      {sections.map(({ key, items }) => {
        const rows = <ol>{items.map(item => item.kind === 'task'
          ? <li key={'task-' + item.task.id}><TaskRow item={item} controls={controls} now={now} /></li>
          : <li key={'event-' + item.event.id}><EventRow item={item} controls={controls} now={now} /></li>)}</ol>
        return key === 'past'
          ? <details key={key} className="timeline-day"><summary>过去的活动 · {items.length} 项</summary>{rows}</details>
          : <section key={key} className="timeline-day"><h3>{sectionTitle(key, today)}</h3>{rows}</section>
      })}
    </section>
  )
}
