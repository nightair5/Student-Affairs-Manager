import { Archive, CheckCircle2, Clock3, Flag, PackageCheck, Plus, Trophy } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { projectAgenda } from '../lib/projectAgenda'
import { formatDeadline } from '../lib/taskLogic'
import { useTaskClock } from '../lib/useTaskClock'
import { WorkspaceControls } from '../components/WorkspaceControls'
import type { Event, Project, Task, WorkPackage } from '../types'

interface ArchivePageProps {
  tasks: Task[]
  projects: Project[]
  workPackages: WorkPackage[]
  events: Event[]
  onExport: () => Promise<string>
  onImport: (serialized: string) => Promise<void>
  onClear: () => Promise<void>
  onAddMilestone: (projectId: string, title: string, dueAt: string) => void
  onToggleMilestone: (projectId: string, milestoneId: string) => void
}

interface ProjectCardProps {
  now: Date
  project: Project
  tasks: Task[]
  workPackages: WorkPackage[]
  events: Event[]
  onAddMilestone: ArchivePageProps['onAddMilestone']
  onToggleMilestone: ArchivePageProps['onToggleMilestone']
}

function ArchiveTask({ task }: { task: Task }) {
  return <div className="project-tree-task">
    <span>{task.status === '已完成' ? '已完成' : '待办'}</span>
    <p><strong>{task.title}</strong><small>{formatDeadline(task.deadline)}</small>
      {task.nextAction && task.nextAction !== task.title && <small>{task.nextAction}</small>}
    </p>
  </div>
}

function ProjectCard({ now, project, tasks, workPackages, events, onAddMilestone, onToggleMilestone }: ProjectCardProps) {
  const [adding, setAdding] = useState(false)
  const [title, setTitle] = useState('')
  const [dueAt, setDueAt] = useState('')
  const { projectTasks, milestones, currentMilestone, nextTask, nextDeadline, ungrouped, hasPending } = projectAgenda(project, tasks, now)
  const completed = projectTasks.filter((task) => task.status === '已完成').length
  const progress = projectTasks.length ? Math.round((completed / projectTasks.length) * 100) : 0
  const projectPackages = workPackages.filter((workPackage) => workPackage.projectId === project.id)
  const projectEvents = events.filter((event) => event.projectId === project.id)
  const materialCount = projectTasks.reduce((count, task) => count + task.materials.length, 0)
  const missingMaterialCount = projectTasks.reduce((count, task) => count + task.materials.filter((material) => !material.done && (!material.status || material.status === 'missing' || material.status === 'preparing')).length, 0)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!title.trim() || !dueAt) return
    onAddMilestone(project.id, title, dueAt)
    setTitle('')
    setDueAt('')
    setAdding(false)
  }

  return <article className="project-card" data-accent="green">
    <div className="project-card-top">
      <span className="project-icon"><Archive size={19} /></span>
      <button className="detail-edit-button" type="button" onClick={() => setAdding((value) => !value)}><Plus size={15} />添加节点</button>
    </div>
    <span className="category-label">{project.category}</span>
    <h2>{project.title}</h2>
    <p>{project.objective || `${project.sourceIds.length} 份来源 · ${project.taskIds.length} 项确认任务`}</p>
    <div className="project-command-summary">
      <span><small>当前阶段</small><strong>{currentMilestone?.title ?? '待整理'}</strong></span>
      <span><small>最近截止</small><strong>{nextDeadline ? formatDeadline(nextDeadline, now) : hasPending ? '时间待确认' : '暂无'}</strong></span>
      <span><small>主要风险</small><strong>{missingMaterialCount ? `缺 ${missingMaterialCount} 项材料` : '暂无明显风险'}</strong></span>
    </div>
    <div className="project-progress"><span><i style={{ width: `${progress}%` }} /></span><small>{progress}%</small></div>
    {adding && <form className="milestone-form" onSubmit={submit}>
      <label className="field"><span>节点名称</span><input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="例如：完成报名材料初审" required /></label>
      <label className="field"><span>节点时间</span><input type="datetime-local" value={dueAt} onChange={(event) => setDueAt(event.target.value)} required /></label>
      <button className="secondary-button" type="submit"><Plus size={15} />保存节点</button>
    </form>}
    <div className="milestone-list" aria-label={`${project.title} 的里程碑`}>
      {milestones.length ? milestones.map((milestone) => <button key={milestone.id} type="button" aria-pressed={milestone.status === '已完成'} className={milestone.status === '已完成' ? 'milestone-item done' : 'milestone-item'} onClick={() => onToggleMilestone(project.id, milestone.id)}>
        {milestone.status === '已完成' ? <CheckCircle2 size={15} /> : <Flag size={15} />}
        <span><strong>{milestone.title}</strong><small>{formatDeadline(milestone.dueAt, now)}</small></span>
      </button>) : <p className="muted-copy">暂无里程碑，可手动添加节点。</p>}
    </div>
    <details className="project-detail-tree">
      <summary>查看阶段、任务与材料</summary>
      {nextTask && <div className="project-next-action"><Clock3 size={16} /><span><small>下一步行动</small><strong>{nextTask.nextAction || nextTask.title}</strong></span></div>}
      {milestones.map((milestone) => {
        const stageTasks = milestone.members
        const stagePackages = projectPackages.filter((workPackage) => workPackage.milestoneId === milestone.id)
        return <section className={milestone.id === currentMilestone?.id ? 'project-stage current' : 'project-stage'} key={milestone.id}>
          <header><span><strong>{milestone.title}</strong><small>{milestone.objective || '阶段目标待补充'}</small></span><em>{stageTasks.filter((task) => task.status === '已完成').length}/{stageTasks.length}</em></header>
          {stagePackages.map((workPackage) => <div className="project-work-package" key={workPackage.id}><strong>{workPackage.title}</strong>{stageTasks.filter((task) => task.workPackageId === workPackage.id).map((task) => <ArchiveTask key={task.id} task={task} />)}</div>)}
          {stageTasks.filter((task) => !stagePackages.some(group => group.id === task.workPackageId)).map((task) => <ArchiveTask key={task.id} task={task} />)}
          {!stageTasks.length && <p className="muted-copy">该阶段暂无已确认的任务。</p>}
        </section>
      })}
      {ungrouped.length > 0 && <section className="project-stage">
        <strong>未分阶段的任务</strong>
        {ungrouped.map(task => <ArchiveTask key={task.id} task={task} />)}
      </section>}
      {projectEvents.length > 0 && <section className="project-events"><strong>事件安排</strong>
        {projectEvents.map(event => <p key={event.id}>
          {event.title} · {event.needsConfirmation ? '时间待确认' : formatDeadline(event.startAt ?? '', now)}
        </p>)}
      </section>}
      <div className="project-material-summary"><PackageCheck size={17} /><span>材料 {materialCount} 项 · {missingMaterialCount ? `${missingMaterialCount} 项未准备好` : '已准备齐全或暂无材料'}</span></div>
      <p className="project-history-summary">{project.sourceIds.length} 份来源 · 最后更新 {formatDeadline(project.updatedAt, now)}</p>
    </details>
    <footer><span>{projectTasks.length} 项关联任务</span><span>{milestones.filter((item) => item.status === '已完成').length}/{milestones.length} 个节点完成</span></footer>
  </article>
}

export function ArchivePage({ tasks, projects, workPackages, events, onExport, onImport, onClear, onAddMilestone, onToggleMilestone }: ArchivePageProps) {
  const now = useTaskClock()
  return <main className="page">
    <header className="page-header"><div><span className="eyebrow">长期成果沉淀</span><h1>项目档案</h1><p>确认的任务、材料和来源均可追溯到对应项目；里程碑由你确认和维护。</p></div><div className="header-stat"><Trophy size={20} /><span><strong>{projects.length}</strong> 个已创建项目</span></div></header>
    {projects.length ? <div className="archive-grid">{projects.map((project) => <ProjectCard now={now} key={project.id} project={project} tasks={tasks} workPackages={workPackages} events={events} onAddMilestone={onAddMilestone} onToggleMilestone={onToggleMilestone} />)}</div> : <div className="empty-state"><Archive size={34} /><h2>还没有项目档案</h2><p>确认任务时选择新建项目，就能在这里查看进度。</p></div>}
    <WorkspaceControls counts={{ projects: projects.length, tasks: tasks.length, events: events.length }}
      onExport={onExport} onImport={onImport} onClear={onClear} />
  </main>
}
