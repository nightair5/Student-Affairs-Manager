import { useId } from 'react'
import { taskChannels } from '../lib/taskChannels'
import {
  AlarmClock,
  ArrowUpRight,
  CheckCircle2,
  CircleAlert,
  Clock3,
  Paperclip,
  Pin,
  Play,
} from 'lucide-react'
import { isMaterialSatisfied } from '../lib/domainEntities'
import type { Task } from '../types'
import {
  deadlineParts,
  formatDuration,
  formatDeadlineDistance,
  calculateTaskPriority,
  getMaterialProgress,
} from '../lib/taskLogic'

interface TaskCardProps {
  task: Task
  now?: Date
  allTasks?: Task[]
  projectTitle?: string
  stageTitle?: string
  channelsByMaterial?: ReadonlyMap<string, string>
  featured?: boolean
  onOpen: (task: Task) => void
  onComplete?: (taskId: string) => void
  onStart?: (taskId: string) => void
  onSnooze?: (taskId: string) => void
  onTogglePin?: (taskId: string) => void
}

export function TaskCard({
  task,
  now = new Date(),
  allTasks = [task],
  projectTitle,
  stageTitle,
  channelsByMaterial,
  featured = false,
  onOpen,
  onComplete,
  onStart,
  onSnooze,
  onTogglePin,
}: TaskCardProps) {
  const descriptionId = useId()
  const destination = taskChannels(task, channelsByMaterial)
  const channelId = destination ? descriptionId : undefined
  const materials = getMaterialProgress(task)
  const pending = task.status === '已完成' ? [] : task.materials.filter(material =>
    !isMaterialSatisfied(material.done, material.status) && material.name.trim() && !task.title.includes(material.name))
  const deadline = deadlineParts(task.deadline, now)
  const priority = calculateTaskPriority(task, allTasks, now)

  return (
    <article
      className={`task-card${featured ? ' featured' : ''}`}
      data-priority={task.priority}
    >
      <div className="task-card-topline">
        <span className="category-label">{projectTitle ?? '独立事项'} · {stageTitle ?? task.category}</span>
        <button className="task-detail-button" type="button" aria-describedby={channelId} onClick={() => onOpen(task)} aria-label={`查看 ${task.title} 详情`}>
          查看详情<ArrowUpRight size={16} />
        </button>
      </div>

      <h3 className="task-card-title">{task.title}</h3>
      {destination && <p className="task-channel" id={channelId}>{destination}</p>}

      <div className="task-timing-panel">
        <div className="task-deadline-block">
          <span><Clock3 size={15} />截止时间{deadline?.year && ' · ' + deadline.year}</span>
          <strong>{deadline?.date ?? '时间待确认'}</strong>
          {deadline && <em>{deadline.weekday} · {deadline.time}</em>}
          {deadline && task.status !== '已完成' && <small>{formatDeadlineDistance(task.deadline, now)}</small>}
        </div>
        <div className="task-duration-block">
          <span>预计用时</span>
          <strong>{formatDuration(task.estimatedMinutes)}</strong>
          {materials.total > 0 && <small><Paperclip size={13} />材料 {materials.done}/{materials.total}</small>}
        </div>
      </div>

      {pending.length > 0 && <p className="task-material-summary">
        待准备 · {pending.slice(0, 2).map(material => material.name).join('、')}{pending.length > 2 && '等 ' + pending.length + ' 项'}
      </p>}
      <p className="priority-reason">排序理由：{priority.reasons.slice(0, 2).join('；')}</p>

      <div className="next-action">
        <span>下一步</span>
        <strong>{task.nextAction}</strong>
      </div>

      <div className="task-card-footer">
        <div className="risk-list" aria-label="任务风险">
          {priority.risks.length ? (
            priority.risks.map((risk) => (
              <span className="risk-tag" key={risk}>
                <CircleAlert size={14} />
                {risk}
              </span>
            ))
          ) : (
            <span className="calm-tag">节奏正常</span>
          )}
        </div>
        <div className="task-card-actions-primary">
          {(onStart || onSnooze || onTogglePin) && <div className="task-quick-actions" aria-label="快速操作">
            {task.status === '待开始' && onStart && <button type="button" aria-describedby={channelId} onClick={() => onStart(task.id)}><Play size={15} />开始</button>}
            {onSnooze && <button type="button" aria-describedby={channelId} onClick={() => onSnooze(task.id)}><AlarmClock size={15} />{priority.isPinned ? '取消置顶并稍后' : '稍后'}</button>}
            {onTogglePin && <button type="button" aria-pressed={priority.isPinned} aria-describedby={channelId} onClick={() => onTogglePin(task.id)}><Pin size={15} />{priority.isPinned ? '取消置顶' : '置顶'}</button>}
          </div>}
          {onComplete && (
            <button
              className="complete-button"
              type="button"
              aria-describedby={channelId}
              onClick={() => onComplete(task.id)}
            >
              <CheckCircle2 size={19} />
              标记完成
            </button>
          )}
        </div>
      </div>
    </article>
  )
}
