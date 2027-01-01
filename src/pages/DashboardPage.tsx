import { useTaskClock } from '../lib/useTaskClock'
import { ArrowRight, ClipboardPaste, CalendarPlus, Inbox, Upload } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'
import { ActionTimeline } from '../components/ActionTimeline'
import type { Preparations } from '../lib/actionTimeline'
import { getFocusTasks } from '../lib/taskLogic'
import { extractionNotice, type ExtractionDetails, type ExtractionState } from '../lib/extractionNotice'
import { isPublicSite } from '../lib/siteStorage'
import type { Event, Project, Source, Task } from '../types'

interface DashboardPageProps {
  tasks: Task[]
  events?: Event[]
  preparations?: Preparations
  busy?: boolean
  onCalendar?: (day: string) => void
  onRemoveEvent?: (event: Event) => void
  projects: Project[]
  stageLabels?: ReadonlyMap<string, string>
  channelsByMaterial?: ReadonlyMap<string, string>
  pendingReviewCount: number
  results?: ReactNode
  organizing?: boolean
  existingSources?: Source[]
  onOpenGuide?: () => void
  onQuickCapture: (content: string, reviewOnly?: boolean) => Promise<void>
  onOpenIntake: () => void
  onOpenTask: (task: Task) => void
  onCompleteTask: (taskId: string) => void
  onStartTask: (taskId: string) => void
  onSnoozeTask: (taskId: string) => void
  onTogglePinTask: (taskId: string) => void
  onShowTasks: () => void
  onShowInbox: () => void
  smartExtractionStatus: ExtractionState
  extractionDetails?: ExtractionDetails | null
}

function todayLabel(now: Date): string {
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'long', day: 'numeric', weekday: 'long',
  }).format(now)
}

export function DashboardPage({
  tasks,
  events = [],
  preparations = new Map(),
  busy = false,
  onCalendar,
  onRemoveEvent,
  projects,
  stageLabels,
  channelsByMaterial,
  pendingReviewCount,
  onQuickCapture,
  organizing,
  existingSources,
  onOpenGuide,
  results,
  onOpenIntake,
  onOpenTask,
  onCompleteTask,
  onStartTask,
  onSnoozeTask,
  onTogglePinTask,
  onShowTasks,
  onShowInbox,
  smartExtractionStatus,
  extractionDetails,
}: DashboardPageProps) {
  const notice = extractionNotice(smartExtractionStatus, extractionDetails)
  const [quickText, setQuickText] = useState('')
  const [reviewOnly, setReviewOnly] = useState(false)
  const [captureFailed, setCaptureFailed] = useState(false)
  const [isParsing, setIsParsing] = useState(false)
  const now = useTaskClock()
  const original = quickText.trim()
  const repeated = !reviewOnly && original && existingSources?.some(source =>
    (source.rawText ?? source.content)?.trim() === original)
  const focusTasks = getFocusTasks(tasks, now)

  const submitQuickCapture = async (event: FormEvent) => {
    event.preventDefault()
    const content = quickText.trim()
    if (!content || isParsing || organizing) return
    setIsParsing(true)
    setCaptureFailed(false)
    try {
      await onQuickCapture(content, reviewOnly)
      setReviewOnly(false)
      setQuickText('')
    } catch {
      setCaptureFailed(true)
    } finally {
      setIsParsing(false)
    }
  }

  return (
    <main className="page dashboard-page">
      <header className="simple-dashboard-header">
        <div>
          <span className="date-line">{todayLabel(now)}</span>
          <h1>{focusTasks.length ? <>今天先做这 <em>{focusTasks.length}</em> 件事</> : '把通知变成日程'}</h1>
          <p>{isPublicSite
            ? '保存在当前浏览器，旧试用资料单独保留。'
            : '保存在当前浏览器，不会自动同步到其他设备。'}
            {onOpenGuide && <button type="button" className="quick-guide" onClick={onOpenGuide}>使用帮助</button>}
          </p>
        </div>
      </header>

      <form className="quick-capture" onSubmit={submitQuickCapture}>
        <div className="quick-capture-heading">
          <span className="quick-capture-icon"><ClipboardPaste size={20} /></span>
          <div><strong>粘贴通知</strong><small>{reviewOnly ? '只生成草稿，由你决定加入哪些事项。' : '明确的待办和活动直接加入，可修改、可撤销。'}</small></div>
          <span className={`ai-assist-status ${smartExtractionStatus}`}>
            {notice.label}
          </span>
        </div>
        <textarea readOnly={isParsing || organizing} value={quickText} onChange={(event) => setQuickText(event.target.value)} rows={3} placeholder="例如，明天下午 3 点前提交报名表，后天下午 2 点参加说明会。" aria-label="快速粘贴通知" />
        {repeated && <p className="schedule-hint" role="status">之前录过这份通知。再整理会单独添加一份，原安排不变。</p>}
        <small className="cloud-send-disclosure">{notice.send}</small>
        <div className="quick-capture-actions one-click-actions">
          <button className="text-button" type="button" disabled={isParsing || organizing} onClick={onOpenIntake}><Upload size={15} />文件、图片或链接</button>
          <label className="review-first"><input type="checkbox" disabled={isParsing || organizing} checked={reviewOnly} onChange={e => setReviewOnly(e.target.checked)} />先核对</label>
          <button className="primary-button" type="submit" disabled={!quickText.trim() || isParsing || organizing}>
            {isParsing || organizing ? '正在整理…' : <><CalendarPlus size={17} />{reviewOnly ? '整理成草稿' : '一键整理并加入日程'}</>}
          </button>
        </div>
        {captureFailed && <p role="alert">整理未完成，请保留原文并检查本机存储。</p>}
        {notice.limits && <details className="quota-note"><summary>云端用量{extractionDetails?.remaining !== undefined && ' · 今日最多还可调用 ' + extractionDetails.remaining + ' 次'}</summary>{notice.limits}</details>}
      </form>

      {results}

      {pendingReviewCount > 0 && <button className="pending-review-banner" type="button" onClick={onShowInbox}>
        <Inbox size={18} />
        <span><strong>{pendingReviewCount} 项留在草稿里</strong><small>有需要时再处理，不影响已加入的安排。</small></span>
        <ArrowRight size={17} />
      </button>}

      <ActionTimeline now={now}
        tasks={tasks} events={events} preparations={preparations} projects={projects}
        stageLabels={stageLabels} channelsByMaterial={channelsByMaterial} busy={busy}
        onOpenTask={onOpenTask} onCompleteTask={onCompleteTask} onStartTask={onStartTask}
        onSnoozeTask={onSnoozeTask} onTogglePinTask={onTogglePinTask} onShowTasks={onShowTasks}
        onCalendar={day => onCalendar?.(day)} onRemoveEvent={event => onRemoveEvent?.(event)}
      />
    </main>
  )
}
