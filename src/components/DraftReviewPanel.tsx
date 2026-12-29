import { AlertTriangle, Check, CheckCheck, Clock3, FolderTree, ListChecks, PencilLine, ShieldCheck, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { applyDaySchedule, daySchedule, reviewTimeReasons } from '../recognition/daySchedule'
import { DayScheduleEditor } from './DayScheduleEditor'
import { pendingVenueNote, remainingWarnings, reviewDelivery } from '../recognition/reviewWarnings'
import { inspectMaterialRename } from '../recognition/materialRename'
import { reviewChannels } from '../recognition/reviewMaterials'
import { reviewAudience } from '../recognition/reviewAudience'
import { previewTentativeTime } from '../recognition/tentativeTime'
import { applyReplyDeadline } from '../recognition/replyDeadline'
import { ReplyDeadlineEditor } from './ReplyDeadlineEditor'
import { useDialogFocusTrap } from '../lib/useDialogFocusTrap'
import type { DraftItem, Event, ExtractionDraft, InferenceLevel, ParsedSuggestion, Project, RecognitionFeedbackRecord, Source, Task, TaskCategory } from '../types'
import { instantToWallClock, isDateOnly, parseBusinessDateTime, resolveWorkspaceTimeZone } from '../lib/timeSemantics'
import { updateEventTime } from '../recognition/reviewEventTime'
import { reviewDeadlineOrder, type DeadlineOrderNote } from '../recognition/reviewDeadlineOrder'
import { reviewDependencyIssues } from '../recognition/reviewDependencies'
import { ignoredEvents, materialChoices, pendingEvents, reviewPlanInput } from '../recognition/reviewState'
import type { TimePointSuggestionV2 } from '../recognition/types'

import { materialExcerpt } from './reviewMaterialExcerpt'
import { ReviewSource, type ReviewLocation } from './ReviewSource'
import { reviewFormatLabels } from './reviewFormatLabels'
import { ReviewMaterialField } from './ReviewMaterialField'
import { createMaterialEditor, type MaterialInput, type MaterialIntent } from './reviewMaterialInput'
import { draftItemActions, type DraftItemBindings } from './draftItemActions'

interface DraftReviewPanelProps extends DraftItemBindings {
  feedback: RecognitionFeedbackRecord[]
  onEventDecision: (eventId: string, decision: 'ignored' | 'restored') => void
  onApplyDaySchedule: (changed: ReturnType<typeof applyDaySchedule>) => void
  onApplyReplyDeadline: (changed: ReturnType<typeof applyReplyDeadline>) => void
  onEventTime: (changed: ReturnType<typeof updateEventTime>) => void
  onClearDependency: (itemId: string, dependencyId: string) => void
  savedEvents: Event[]
  savedTasks?: Task[]
  confirming: boolean
  notice: { text: string; undo?: () => void } | null
  onDismissNotice: () => void
  draft: ExtractionDraft
  source: Source | null
  onArchive: () => void
  onClose: () => void
  onConfirm: (itemId: string) => void
  onConfirmAll: () => void
  projectWillCreate: boolean
  projects: Project[]
  onProjectChoice: (value: string) => void
  onKeepExplicit: () => void
  onMoveTask: (taskTempId: string, milestoneTempId: string) => void
  onToggleRecognitionEntity: (kind: 'event' | 'material' | 'timePoint', tempId: string, selected: boolean) => void
  onToggleTaskSelected: (itemId: string, selected: boolean) => void
}

const categories: TaskCategory[] = ['比赛', '保研', '课程', '老师任务', '其他']

const timeLabels: Record<TimePointSuggestionV2['type'], string> = {
  registration_deadline: '报名截止', submission_deadline: '提交截止', task_deadline: '任务截止',
  event_start: '活动开始', event_end: '活动结束', result_announcement: '结果公布', planned_start: '计划开始',
}

function deadlineLabel(value: string, timezone?: string): string {
  const zone = timezone ? resolveWorkspaceTimeZone(timezone) : undefined
  const year = new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: zone })
  if (isDateOnly(value)) {
    const prefix = value.slice(0, 4) === year.format(new Date()) ? '' : value.slice(0, 4) + '年'
    return prefix + value.slice(5).replace('-', '月') + '日 · 未指定时刻'
  }
  const date = timezone ? parseBusinessDateTime(value, timezone) : new Date(value)
  if (!date || Number.isNaN(date.getTime())) return '日期待确认'
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit',
    timeZone: zone, year: year.format(date) === year.format(new Date()) ? undefined : 'numeric',
  }).format(date)
}

const inferenceLabels: Record<InferenceLevel, string> = {
  explicit: '原文明确',
  strong_inference: '强推断',
  optional_suggestion: '可选建议',
}

type EventTimeEdit = (eventId: string, endpoint: 'start' | 'end', value: string) => void

function EventTimeFields({ eventId, start, end, onEventTime, confirming }: {
  eventId: string
  start?: TimePointSuggestionV2
  end?: TimePointSuggestionV2
  onEventTime: EventTimeEdit
  confirming: boolean
}) {
  const [expanded, setExpanded] = useState(!start?.normalizedValue || !!start.needsConfirmation || !!end?.needsConfirmation)
  const zone = resolveWorkspaceTimeZone(start?.timezone ?? end?.timezone)
  return <details className="review-event-time" open={expanded} onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary>{start?.normalizedValue ? '修改活动时间' : '补充活动时间'}</summary>
    <small>按{zone === 'Asia/Shanghai' ? '北京时间' : zone}填写。仅在勾选活动并确认后加入日历。</small>
    {(['start', 'end'] as const).map(endpoint => {
      const point = endpoint === 'start' ? start : end
      const time = point?.normalizedValue && parseBusinessDateTime(point.normalizedValue, point.timezone)
      const value = time ? instantToWallClock(time, point?.timezone).toISOString().slice(0, 16) : ''
      return <label key={endpoint}>
        {endpoint === 'start' ? '活动开始时间' : '活动结束时间' + (end?.evidenceIds.length ? '' : '（选填）')}
        <input type="datetime-local" value={value} disabled={confirming}
          onChange={change => onEventTime(eventId, endpoint, change.target.value)} />
        {!time && point?.normalizedValue && <small>{deadlineLabel(point.normalizedValue, point.timezone)}</small>}
      </label>
    })}
  </details>
}

export function DraftReviewPanel({ onArchive, onApplyDaySchedule, onApplyReplyDeadline, feedback, onEventDecision, onEventTime, onClearDependency, savedEvents, savedTasks, confirming, notice, onDismissNotice, draft, source, onClose, onEditItem, onConfirm, onItemNotice, onConfirmAll, projectWillCreate, projects, onProjectChoice, onKeepExplicit, onMoveTask, onToggleRecognitionEntity, onToggleTaskSelected }: DraftReviewPanelProps) {
  const { onUpdate, onMaterialDecision, onReject, onSplitTask, onMergeTask } = draftItemActions(draft, onEditItem, onItemNotice)
  const titleId = useId()
  const panelRef = useRef<HTMLElement>(null)
  const deadlineChoice = useRef<HTMLInputElement>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const materialRef = useRef<HTMLInputElement>(null)
  const [materialInput, setMaterialInput] = useState<MaterialInput | null>(null)
  const [editor] = useState(() => createMaterialEditor(setMaterialInput, inspectMaterialRename))
  useEffect(() => editor.watch(window), [editor])
  const materialError = Boolean(materialInput?.error || materialInput?.pending)
  const proceed = useCallback((intent: MaterialIntent) => {
    if (intent === 'close') onClose()
    else if (intent === 'all') onConfirmAll()
    else onConfirm(intent.id)
  }, [onClose, onConfirmAll, onConfirm])
  useEffect(() => {
    const intent = editor.resume(materialInput, draft)
    if (intent) proceed(intent)
  }, [draft, editor, materialInput, proceed])
  function finish(intent: MaterialIntent) {
    if (editor.apply(draft, onUpdate, intent)) proceed(intent)
    else materialRef.current?.focus()
  }
  function beforeChange(change: () => void) {
    if (editor.apply(draft, onUpdate)) change()
    else materialRef.current?.focus()
  }
  const [evidenceLocation, setEvidenceLocation] = useState<ReviewLocation>()
  function setActiveEvidence(quote: string) {
    setEvidenceLocation({ quote })
  }
  function returnToMaterial() {
    const button = evidenceLocation?.origin
    setEvidenceLocation(undefined)
    if (!button?.isConnected) return
    button.focus({ preventScroll: true })
    button.scrollIntoView({ block: 'center', inline: 'nearest' })
  }
  const pending = draft.items.filter((item) => item.status === '待确认')
  const selectedPending = pending.filter((item) => item.selected !== false)
  const processed = draft.items.length - pending.length
  const remainingEvents = pendingEvents(draft, savedEvents, feedback)
  const ignored = ignoredEvents(draft, savedEvents, feedback)
  const { selection, error, deadlineChoiceId } = reviewPlanInput(draft, savedEvents, undefined, feedback)
  const issues = reviewDependencyIssues(draft)
  const deadlineNotes = reviewDeadlineOrder(draft, savedTasks)
  const eventCount = remainingEvents.filter(event => event.selected ?? event.inferenceLevel === 'explicit').length
  const canSubmit = selectedPending.length + eventCount > 0 && !error && !materialError && !confirming
  const pendingCount = pending.length + remainingEvents.length
  const handled = pendingCount === 0 && (processed > 0 || ignored.length > 0)
  const countLabel = [pending.length && pending.length + ' 项任务', remainingEvents.length && remainingEvents.length + ' 个活动']
    .filter(Boolean).join('、')
  useDialogFocusTrap(panelRef, () => finish('close'))
  const sourceText = source?.content ?? source?.rawText ?? source?.contentPreview ?? '原文暂不可用'
  const formatSource = source && source.id === draft.sourceId ? source.content ?? source.rawText ?? '' : ''
  const recognition = draft.recognitionResult
  const pendingMaterials = recognition?.materials.filter(material =>
    pending.some(item => material.relatedTaskTempIds.includes(item.suggestion.id))) ?? []
  const channels = new Map(pending.map(item => [item.id, reviewChannels(item, pendingMaterials)]))
  function timeOwner(item: DraftItem) {
    const title = item.suggestion.title
    const routes = channels.get(item.id)?.destinations
    return routes && pending.some(other => other !== item && other.suggestion.title === title)
      ? title + '（' + routes + '）' : title
  }
  const groups = pending.flatMap(item => materialChoices(draft, item.suggestion.id))
  const pendingPoints = recognition?.timePoints.filter(point =>
    pending.some(item => point.relatedTaskTempIds.includes(item.suggestion.id))
    || remainingEvents.some(event => [event.startTimePointTempId, event.endTimePointTempId].includes(point.tempId))) ?? []
  const scheduleSource = source?.rawText ?? source?.content ?? ''
  const schedule = daySchedule(draft, scheduleSource)
  const editEventTime: EventTimeEdit = (id, endpoint, value) => onEventTime(updateEventTime(draft, savedEvents, id, endpoint, value))
  const missingScheduleTime = !deadlineChoiceId && schedule?.items.some(item => error?.includes('“' + item.title + '”的截止时间'))
  const taskMeta = new Map(recognition
    ? [
        ...recognition.standaloneTasks,
        ...recognition.milestones.flatMap((milestone) => [
          ...milestone.tasks,
          ...milestone.workPackages.flatMap((workPackage) => workPackage.tasks),
        ]),
      ].map((task) => [task.tempId, task] as const)
    : [])
  const taskEvidence = pending.map(item => taskMeta.get(item.suggestion.id)?.evidenceIds ?? [])
  const channelEvidence = new Set(taskEvidence.flat())
  const allTaskEvidence = new Set([...taskMeta.values()].flatMap(task => task.evidenceIds))
  const timeReasons = recognition ? reviewTimeReasons(recognition, pendingPoints) : []
  const reasons = recognition ? remainingWarnings(recognition, timeReasons, remainingEvents, taskEvidence) : []
  const cleared = Boolean(recognition?.modelName === 'local-rules' && recognition.quality.reviewReasons.length
    && !reasons.length && !recognition.conflicts.length)
  const datesResolved = cleared && !timeReasons.length
  const warning = !cleared && recognition?.quality.needsHumanReview
  const pendingEvidence = new Set([...pendingPoints, ...remainingEvents].flatMap(item => item.evidenceIds))
  const notes = recognition?.ambiguities.filter(note => note.field === '取消说明' || note.field === '办理材料' || note.field === '材料归属' ||
    note.field === '提交要求' && !handled && !note.evidenceIds.some(id => allTaskEvidence.has(id)) ||
    note.field === '提交渠道' && note.evidenceIds.some(id => channelEvidence.has(id)) ||
    note.field === '日期核对' && pendingPoints.some(point => point.needsConfirmation
      && point.evidenceIds.includes(note.evidenceIds[0])) ||
    ['日程月份', '年份', '暂定时间', '时间含义'].includes(note.field) && pendingPoints.some(point => point.needsConfirmation
      && point.evidenceIds.some(id => note.evidenceIds.includes(id))) ||
    note.field === '活动地点' && (recognition.modelName === 'local-rules'
      ? pendingVenueNote(note, remainingEvents) : note.evidenceIds.some(id => pendingEvidence.has(id))) ||
    ['原截止时间', '原活动时间', '会前材料', '结果公布时间', '结果发布时间'].includes(note.field)
    && (!/^结果/u.test(note.field) || pendingPoints.some(point => point.type === 'result_announcement'
      && !point.normalizedValue && point.evidenceIds.some(id => note.evidenceIds.includes(id))))
    && note.evidenceIds.some(id => pendingEvidence.has(id))) ?? []
  function reviewNote(note: (typeof notes)[number]) {
    if (recognition?.modelName !== 'local-rules' || !['原截止时间', '原活动时间'].includes(note.field)) return note.message
    const points = pendingPoints.filter(point => point.evidenceIds.includes(note.evidenceIds[0]))
    return points.length && points.every(point => point.normalizedValue && !point.needsConfirmation)
      ? note.message.replace(/，新时间待确认。$/u, '，已在草稿中补充新时间。') : note.message
  }
  const informational = !handled && !pendingCount && !!recognition
  const checklist = informational && notes.some(note => note.field === '办理材料')
  const onlyWithdrawn = informational && notes.some(note => note.field === '取消说明')
  const emptyTitle = onlyWithdrawn ? '原通知事项已取消' : checklist ? '办理材料说明' : '未识别出明确行动'
  const groupedItemIds = new Set<string>()
  const renderItem = (item: DraftItem, index: number, milestoneTempId?: string) => {
    groupedItemIds.add(item.suggestion.id)
    const metadata = taskMeta.get(item.suggestion.id)
    return <DraftItemReview
      key={item.id}
      index={index}
      item={item}
      editing={editingId === item.id}
      confirming={confirming || Boolean(materialError)}
      inferenceLevel={metadata?.inferenceLevel}
      deadlineNotes={deadlineNotes.filter(({ before, after }) => (before.itemId === editingId ? before : after).itemId === item.id)}
      prerequisites={metadata?.dependencyTempIds.map(id => draft.items.find(d => d.suggestion.id === id)?.suggestion.title)
        .filter(Boolean).join('、')}
      condition={reviewAudience(recognition, metadata?.evidenceIds)}
      channel={channels.get(item.id)?.summary}
      delivery={reviewDelivery(recognition, metadata?.evidenceIds)}
      milestones={recognition?.milestones.map((milestone) => ({ id: milestone.tempId, title: milestone.title })) ?? []}
      milestoneTempId={milestoneTempId}
      materialField={editingId === item.id && <ReviewMaterialField item={item} inputRef={materialRef}
        editor={editor} input={materialInput?.itemId === item.id ? materialInput : null}
        apply={() => editor.apply(draft, onUpdate)}
        decide={choice => editor.decide(choice, onMaterialDecision)} />}
      onMoveTask={(taskId, target) => beforeChange(() => onMoveTask(taskId, target))}
      mergeTargets={pending.filter((candidate) => candidate.id !== item.id).map((candidate) => ({ id: candidate.id, title: candidate.suggestion.title }))}
      onSplitTask={id => beforeChange(() => onSplitTask(id))}
      onMergeTask={(id, target) => beforeChange(() => onMergeTask(id, target))}
      onToggleEdit={() => beforeChange(() => setEditingId(current => current === item.id ? null : item.id))}
      onUpdate={onUpdate}
      onConfirm={id => finish({ id })}
      onReject={id => beforeChange(() => onReject(id))}
      onToggleSelected={(selected) => onToggleTaskSelected(item.id, selected)}
      onFocusEvidence={setActiveEvidence}
    />
  }

  return <div className="modal-backdrop detail-backdrop" role="presentation">
    <aside ref={panelRef} className="detail-panel review-panel" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <header className="detail-header review-header">
        <div><span className="category-label">第 2 步 · {draft.modelName === 'manual-entry' ? '手动录入' : draft.modelName?.includes('deepseek') ? 'DeepSeek 建议' : '本地规则建议'}</span><h2 id={titleId}>{handled ? '这份通知已处理' : countLabel ? '识别出 ' + countLabel : emptyTitle}</h2>
          <p>{handled ? (ignored.length ? '已忽略的活动可在待确认页恢复。' : '没有待核对的建议。') : informational ? '原文已保存在本机，不会创建任务或活动。' : '核对时间和适用条件，勾选后再加入。'}</p></div>
        <button className="icon-button" type="button" disabled={confirming} onClick={() => finish('close')} aria-label="稍后处理并关闭"><X size={20} /></button>
      </header>
      <fieldset className="detail-body review-body" disabled={confirming}>
        {!informational && <div className="review-summary"><div className="review-progress"><ListChecks size={18} /><span><strong>{pendingCount} 项待确认</strong><small>{processed ? `已处理 ${processed} 项` : '确认后才会进入今日和任务中心'}</small></span></div>
        </div>}
        {recognition && !handled && !informational && <section className="recognition-overview" aria-label="项目匹配与识别质量">
          <div className="recognition-project-choice">
            <div><FolderTree size={18} /><span><strong>项目归属建议</strong><small>{recognition.projectMatch.reasons.join('；') || '请人工选择项目归属'}</small></span></div>
            <label><span className="sr-only">选择项目归属</span><select value={recognition.projectMatch.decision === 'existing_project' && recognition.projectMatch.matchedProjectId ? `existing:${recognition.projectMatch.matchedProjectId}` : recognition.projectMatch.decision} onChange={(event) => onProjectChoice(event.target.value)}>
              <option value="new_project">新建项目</option>
              {projects.map((project) => <option key={project.id} value={`existing:${project.id}`}>关联：{project.title}</option>)}
              <option value="standalone_task">作为独立事项</option>
              <option value="uncertain">暂不归入项目</option>
            </select></label>
          </div>
          {draft.modelName !== 'manual-entry' && <div className={warning ? 'recognition-quality warning' : 'recognition-quality'}>
            {warning ? <AlertTriangle size={17} /> : <ShieldCheck size={17} />}
            <span>
              <strong>{datesResolved ? '待确认日期已核对' : warning ? '需要重点核对' : cleared ? '请核对剩余事项' : '结构校验通过'}</strong>
              <small>{reasons.join('；') || (datesResolved ? '待定时间已补充，请核对后确认。'
                : cleared ? '请核对下方内容后再加入。' : `证据覆盖 ${Math.round(recognition.quality.evidenceCoverage * 100)}%`)}</small>
            </span>
            <button type="button" className="text-button" onClick={() => beforeChange(onKeepExplicit)}>只保留原文明确</button>
          </div>}
          {recognition.conflicts.length > 0 && <div className="recognition-conflicts"><strong>发现 {recognition.conflicts.length} 项冲突</strong>{recognition.conflicts.map((conflict) => <p key={conflict.id}>{conflict.message}</p>)}</div>}
        </section>}
        <ReviewSource text={sourceText} location={evidenceLocation} onReturn={returnToMaterial} />
        <section className="review-list recognition-tree" aria-label="项目树待确认事项">
          {notes.map(note => <div key={note.id} className="recognition-conflicts">
            <p>{reviewNote(note)}</p>
            {recognition?.evidence.filter(ref => note.evidenceIds[0] === ref.id && ref.quote).map(ref =>
              <button key={ref.id} className="text-button" type="button" onClick={() => setActiveEvidence(ref.quote)}>核对原文</button>)}
          </div>)}
          {schedule && <DayScheduleEditor
            key={draft.id} draft={draft} schedule={schedule} sourceText={scheduleSource}
            confirming={confirming} onApply={month => onApplyDaySchedule(applyDaySchedule(draft, scheduleSource, month))}
          />}
          {issues.filter(issue => issue.clearable || issue.message !== error).map(issue => <div key={issue.itemId + ':' + issue.dependencyTempId} className="recognition-conflicts">
            <p>{issue.message}</p>
            {issue.clearable && <button className="text-button" type="button" onClick={() => onClearDependency(issue.itemId, issue.dependencyTempId)}>已核对原文，解除这条无效关联</button>}
          </div>)}
          {recognition?.milestones.map((milestone) => <details className="recognition-stage" key={milestone.tempId} open>
            <summary><span><strong>{milestone.title}</strong><small>{milestone.objective || '阶段目标待确认'}</small></span><em>{milestone.tasks.length + milestone.workPackages.reduce((count, workPackage) => count + workPackage.tasks.length, 0)} 项</em></summary>
            {milestone.tasks.map((task) => {
              const item = draft.items.find((candidate) => candidate.suggestion.id === task.tempId)
              return item ? renderItem(item, draft.items.indexOf(item), milestone.tempId) : null
            })}
            {milestone.workPackages.map((workPackage) => <section className="recognition-work-package" key={workPackage.tempId}><header><strong>{workPackage.title}</strong><small>{workPackage.objective}</small></header>{workPackage.tasks.map((task) => { const item = draft.items.find((candidate) => candidate.suggestion.id === task.tempId); return item ? renderItem(item, draft.items.indexOf(item), milestone.tempId) : null })}</section>)}
          </details>)}
          {draft.items.filter((item) => !groupedItemIds.has(item.suggestion.id)).map((item, index) => renderItem(item, index))}
          {informational && !onlyWithdrawn && !checklist && <div className="empty-state compact"><ShieldCheck size={28} /><h3>请对照原文核实</h3><p>如有遗漏，可关闭后选择手动录入。归档的草稿可在待确认页恢复。</p></div>}
          {recognition && pendingMaterials.length ? <section className="recognition-entity-list">
            <h3>材料</h3>
            {pendingMaterials.map(material => {
              const excerpt = !material.required ? materialExcerpt(material, recognition.evidence, formatSource) : undefined
              const hasEvidence = recognition.evidence.some(entry => material.evidenceIds.includes(entry.id))
              const checkChannel = material.submissionChannel && !recognition.evidence.some(entry =>
                material.evidenceIds.includes(entry.id) && entry.quote.replace(/\s/gu, '').includes(material.name.replace(/\s/gu, '')))
              const enabled = material.relatedTaskTempIds.some(id => selectedPending.some(item => item.suggestion.id === id))
              const group = groups.find(options => options.some(option => option.tempId === material.tempId))
              const constraints = [
                ...(material.quantity == null ? [] : [material.quantity + ' 份']),
                ...reviewFormatLabels(material, recognition.evidence, formatSource),
                ...material.namingRequirements.map(name => '命名为“' + name + '”'),
              ].join('、')
              const hint = !material.required ? excerpt?.quote ?? '请核对适用条件'
                : constraints || (hasEvidence ? '具体要求请回看原文' : '手动补充')
              const label = <label key={material.tempId}>
                <input type={group ? 'radio' : 'checkbox'} name={group && 'choice-' + group[0].tempId} disabled={!enabled || !!materialError} checked={enabled && material.selected !== false} onChange={event => onToggleRecognitionEntity('material', material.tempId, event.target.checked)} />
                <span><strong>{material.name}{group ? ' · 选一项' : !material.required && ' · 按需勾选'}</strong>
                  {material.submissionChannel && <small className="material-channel">
                    提交至{material.submissionChannel}{checkChannel && '，请核对材料名称和去向'}
                  </small>}
                  <small>{enabled ? hint : '请先勾选对应任务'}</small>
                  {enabled && !material.required && constraints && <small>{constraints}</small>}
                </span>
              </label>
              if (!excerpt?.unique) return label
              return <div key={material.tempId} className="material-reference">
                {label}
                <button type="button" className="text-button" aria-label={'定位' + material.name + '的原文'}
                  onClick={event => setEvidenceLocation({ quote: excerpt.quote, origin: event.currentTarget })}>定位材料原文</button>
              </div>
            })}
          </section> : null}
          {recognition && pendingPoints.length ? <section className="recognition-entity-list">
            <h3>时间节点</h3>
            {pendingPoints.some(point => point.type === 'result_announcement' && !point.normalizedValue) &&
              pending.map(item => <ReplyDeadlineEditor key={item.id} item={item} draft={draft}
                onApply={(id, releasedAt) => onApplyReplyDeadline(applyReplyDeadline(draft, id, releasedAt))}
              />)}
            {pendingPoints.map(point => {
              const matches = pending.filter(item => point.relatedTaskTempIds.includes(item.suggestion.id))
              const owners = remainingEvents.filter(event => [event.startTimePointTempId, event.endTimePointTempId].includes(point.tempId))
              const owner = [...new Set([...owners.map(event => event.title), ...matches.map(timeOwner)])].join('、')
              const enabled = owners.some(event => event.selected ?? event.inferenceLevel === 'explicit')
                || matches.some(item => item.selected !== false)
              if (!owner) return null
              if (point.type === 'result_announcement' && point.normalizedValue && point.selected === false
                && recognition.modelName === 'local-rules') {
                return <div key={point.tempId} className="reply-release">
                  <strong>结果公布 · {deadlineLabel(point.normalizedValue, point.timezone)}</strong>
                  <small>手动填写，仅保留在草稿。原文写的是“{point.rawText}”。</small>
                </div>
              }
              const preview = previewTentativeTime(draft, scheduleSource, point.tempId)
              if (preview && (preview.kind === 'event' ? owners.some(event => event.tempId === preview.eventId)
                : matches.some(item => item.id === preview.itemId))) {
                const label = preview.value.replace('T', ' ')
                return <div key={point.tempId} className="reply-release">
                  <strong>{timeLabels[point.type]} · {owner}</strong>
                  <small>原文暂定为“{preview.rawText}”。核实后可填入草稿，{preview.kind === 'event' ? '仍需勾选活动。' : '确认后才会保存为截止时间。'}</small>
                  <button type="button" className="text-button" onClick={() => setActiveEvidence(preview.quote)}>定位时间依据</button>
                  <button type="button" className="text-button" disabled={confirming}
                    onClick={() => preview.kind === 'event'
                      ? editEventTime(preview.eventId, preview.endpoint, preview.value)
                      : onUpdate(preview.itemId, { deadline: preview.value })}>已核实，采用 {label}（{preview.timezone}）</button>
                </div>
              }
              return <label key={point.tempId}>
                <input type="checkbox" ref={point.tempId === deadlineChoiceId ? deadlineChoice : undefined}
                  disabled={!enabled || !point.normalizedValue} checked={enabled && !!point.normalizedValue && point.selected !== false}
                  onChange={change => onToggleRecognitionEntity('timePoint', point.tempId, change.target.checked)} />
                <span><strong>{timeLabels[point.type]} · {owner}</strong>
                  <small>{point.normalizedValue ? deadlineLabel(point.normalizedValue, point.timezone) : '时间待定'}{point.needsConfirmation && ' · 待核对'}</small>
                  {!enabled && owners.length > 0 && <small>尚未选择对应活动。勾选下方活动后可核对时间。</small>}
                  {point.evidenceIds.length > 1 && <small>关联依据 {recognition.evidence.filter(ref => point.evidenceIds.slice(1).includes(ref.id)).map(ref => ref.quote).join('、')}</small>}
                  {point.rawText !== point.normalizedValue && <small>{point.evidenceIds.length ? '原文写的是' + point.rawText : '手动补充'}</small>}
                </span>
              </label>
            })}
          </section> : null}
          {remainingEvents.length ? <section className="recognition-events">
            <h3>事件安排</h3>
            {remainingEvents.map(event => <article key={event.tempId}>
              <label><input type="checkbox" checked={event.selected ?? event.inferenceLevel === 'explicit'} onChange={change => onToggleRecognitionEntity('event', event.tempId, change.target.checked)} />
                <strong>{event.title}</strong>
              </label>
              <span>{inferenceLabels[event.inferenceLevel]}</span><p>{event.description}</p>
              {reviewAudience(recognition, event.evidenceIds) && <p className="review-next">{reviewAudience(recognition, event.evidenceIds)}</p>}
              <EventTimeFields eventId={event.tempId} onEventTime={editEventTime} confirming={confirming}
                start={recognition?.timePoints.find(point => point.tempId === event.startTimePointTempId)}
                end={recognition?.timePoints.find(point => point.tempId === event.endTimePointTempId)} />
              <button type="button" className="text-button event-ignore" aria-label={'忽略活动 ' + event.title}
                onClick={() => onEventDecision(event.tempId, 'ignored')}>忽略此活动</button>
            </article>)}
          </section> : null}
          {ignored.length > 0 && <section className="ignored-events" aria-label="已忽略的活动" aria-live="polite">
            {ignored.map(event => <article key={event.tempId}>
              <span>已忽略 · {event.title}</span>
              <button type="button" className="text-button" aria-label={'恢复活动 ' + event.title}
                onClick={() => onEventDecision(event.tempId, 'restored')}>恢复</button>
            </article>)}
          </section>}
        </section>
      </fieldset>
      <footer className="detail-footer review-footer">
        {notice && notice.text !== error && <div className="review-message" role="status"><span>{notice.text}</span>
          {notice.undo && <button className="text-button" type="button" disabled={confirming} onClick={() => { notice.undo?.(); onDismissNotice() }}>撤销</button>}
          <button type="button" className="icon-button" aria-label="关闭提示" onClick={onDismissNotice}><X size={15} /></button>
        </div>}
        {materialError && <span className="inline-error">
          {materialInput?.pending ? '请选择是否保留原材料要求。' : '材料修改尚未保存。'}
          <button type="button" className="text-button" onClick={() => {
            materialRef.current?.focus({ preventScroll: true })
            materialRef.current?.scrollIntoView({ block: 'center', inline: 'nearest' })
          }}>定位材料</button>
        </span>}
        {!materialError && error && <span className="inline-error" role="alert">
          {missingScheduleTime ? '请先补充年月并采用日期，或逐项编辑截止时间。' : error}
          {deadlineChoiceId && <button className="text-button" type="button" disabled={confirming} onClick={() => {
            deadlineChoice.current?.focus({ preventScroll: true })
            deadlineChoice.current?.scrollIntoView({ block: 'center', inline: 'nearest' })
          }}>定位截止时间</button>}
        </span>}
        {!materialError && selection && (selectedPending.length > 0 || eventCount > 0) && <div className="confirmation-preview" aria-label="确认后创建预览">
          <strong>本次将创建</strong>
          <span>{projectWillCreate && selection.taskTempIds.length > 0 ? 1 : 0} 个项目</span>
          <span>{selection.taskTempIds.length} 个任务</span>
          <span>{selection.timePointTempIds.length} 个时间节点</span>
          <span>{selection.materialTempIds.length} 项材料</span>
          <span>{eventCount} 个活动</span>
        </div>}
        <button className="secondary-button" type="button" disabled={confirming} onClick={() => finish('close')}>{pendingCount || informational ? '稍后再处理' : '完成'}</button>
        {informational && <button className="primary-button" type="button" disabled={confirming} onClick={onArchive}>{confirming ? '正在归档…' : '归档并保留原文'}</button>}
        {pendingCount > 0 && <button className="primary-button" type="button" disabled={!canSubmit} onClick={() => finish('all')}><CheckCheck size={17} />{confirming ? '正在加入…' : '加入已选（' + (selectedPending.length + eventCount) + '）'}</button>}
      </footer>
    </aside>
  </div>
}

interface DraftItemReviewProps extends Omit<ReturnType<typeof draftItemActions>, 'onMaterialDecision'> {
  index: number
  item: DraftItem
  editing: boolean
  materialField: ReactNode
  confirming: boolean
  onToggleEdit: () => void
  onConfirm: DraftReviewPanelProps['onConfirm']
  onToggleSelected: (selected: boolean) => void
  onFocusEvidence: (quote: string) => void
  condition?: string
  channel?: string
  delivery?: ReturnType<typeof reviewDelivery>
  prerequisites?: string
  deadlineNotes: DeadlineOrderNote[]
  inferenceLevel?: InferenceLevel
  milestones: Array<{ id: string; title: string }>
  milestoneTempId?: string
  onMoveTask: DraftReviewPanelProps['onMoveTask']
  mergeTargets: Array<{ id: string; title: string }>
}

function DraftItemReview({ index, item, editing, materialField, confirming, onToggleEdit, onUpdate, onConfirm, onReject, onToggleSelected, onFocusEvidence, condition, channel, delivery, prerequisites, deadlineNotes, inferenceLevel, milestones, milestoneTempId, onMoveTask, mergeTargets, onSplitTask, onMergeTask }: DraftItemReviewProps) {
  const suggestion = item.suggestion
  const descriptionId = useId()
  const channelId = channel ? descriptionId : undefined
  const deliveryQuote = delivery?.quote
  const [mergeTargetId, setMergeTargetId] = useState('')
  if (item.status !== '待确认') return <article className={`review-item processed ${item.status === '已拒绝' ? 'rejected' : ''}`}>
    <span className="review-number">{index + 1}</span><div><strong>{suggestion.title}</strong><p>{item.status === '已确认' ? '已加入任务中心' : '已移除，不会创建任务'}</p></div>
  </article>

  return <article className="review-item">
    <header className="review-item-header">
      <label className="review-task-select"><input type="checkbox" aria-describedby={channelId} checked={item.selected !== false} onChange={(event) => onToggleSelected(event.target.checked)} /><span className="sr-only">选择该任务</span></label>
      <span className="review-number">{index + 1}</span>
      <div><strong>{suggestion.title}</strong><time><Clock3 size={14} />{deadlineLabel(suggestion.deadline)}</time></div>
      <button className={editing ? 'review-edit active' : 'review-edit'} type="button" onClick={onToggleEdit}><PencilLine size={14} />{editing ? '收起' : '编辑'}</button>
    </header>
    <div className="review-meta"><span>{suggestion.category}</span><span>{suggestion.priority}优先级</span><span>约 {suggestion.estimatedMinutes} 分钟</span>{suggestion.materials.length > 0 && <span>{suggestion.materials.length} 项材料</span>}{inferenceLevel && <span className={`inference-badge ${inferenceLevel}`}>{delivery && inferenceLevel === 'explicit' ? '提交待核对' : inferenceLabels[inferenceLevel]}</span>}{suggestion.confidence === '低' && <em>请重点核对</em>}</div>
    {channel && <p id={channelId} className="review-next review-channel"><span>原文渠道</span>{channel}</p>}
    {condition && <p className="review-next">{condition}</p>}
    {delivery && <p className="review-next">{delivery.message}
      {deliveryQuote && <button type="button" className="text-button" onClick={() => onFocusEvidence(deliveryQuote)}>核对提交原文</button>}
    </p>}
    {prerequisites && <p className="review-next"><span>先完成</span>{prerequisites}</p>}
    {deadlineNotes.map(({ before, after, zone }) => <p role="status" key={before.itemId + ':' + after.itemId} className="review-next review-deadline-order">
      <strong>请核对截止时间。</strong>“{before.title}”的截止时间（{deadlineLabel(before.value, zone)}）晚于“{after.title}”（{deadlineLabel(after.value, zone)}）。如果会提前完成，可以直接确认。
    </p>)}
    <p className="review-next"><span>下一步</span>{suggestion.nextAction}</p>
    {editing && <fieldset className="review-edit-form"><legend>修改这件事</legend><div className="form-grid">
      <label className="field span-2"><span>任务名称</span><input required maxLength={160} value={suggestion.title} onChange={(event) => onUpdate(item.id, { title: event.target.value })} /></label>
      <label className="field"><span>分类</span><select value={suggestion.category} onChange={(event) => onUpdate(item.id, { category: event.target.value as TaskCategory })}>{categories.map((category) => <option key={category}>{category}</option>)}</select></label>
      <label className="field"><span>截止时间{isDateOnly(suggestion.deadline) && '（可补充时刻）'}</span><input type="datetime-local" value={isDateOnly(suggestion.deadline) ? '' : suggestion.deadline.slice(0, 16)} onChange={(event) => onUpdate(item.id, { deadline: event.target.value })} /></label>
      <label className="field"><span>优先级</span><select value={suggestion.priority} onChange={event => onUpdate(item.id, { priority: event.target.value as ParsedSuggestion['priority'] })}>{['高', '中', '低'].map(value => <option key={value}>{value}</option>)}</select></label>
      <label className="field"><span>预计耗时（分钟）</span><input type="number" required min="5" max="10080" step="1" value={suggestion.estimatedMinutes} onChange={(event) => onUpdate(item.id, { estimatedMinutes: Number(event.target.value) })} /></label>
      <label className="field span-2"><span>下一步动作</span><input required maxLength={500} value={suggestion.nextAction} onChange={(event) => onUpdate(item.id, { nextAction: event.target.value })} /></label>
      {materialField}
      {milestones.length > 0 && <label className="field span-2"><span>移动到阶段</span><select value={milestoneTempId ?? ''} onChange={(event) => onMoveTask(suggestion.id, event.target.value)}>{!milestoneTempId && <option value="">未分组</option>}{milestones.map((milestone) => <option key={milestone.id} value={milestone.id}>{milestone.title}</option>)}</select></label>}
      <div className="review-structure-actions span-2"><button className="text-button" type="button" onClick={() => onSplitTask(item.id)}>拆成两项</button>{mergeTargets.length > 0 && <><label><span className="sr-only">选择合并目标</span><select value={mergeTargetId} onChange={(event) => setMergeTargetId(event.target.value)}><option value="">选择合并目标</option>{mergeTargets.map((target) => <option key={target.id} value={target.id}>{target.title}</option>)}</select></label><button className="text-button" type="button" disabled={!mergeTargetId} onClick={() => mergeTargetId && onMergeTask(item.id, mergeTargetId)}>合并到目标</button></>}</div>
    </div></fieldset>}
    <details className="item-evidence" open={suggestion.confidence === '低'}><summary>为什么这样拆？</summary><p>{suggestion.evidence || '原文未直接说明，需要人工确认。'}</p>{suggestion.evidenceRefs?.length ? <ul>{suggestion.evidenceRefs.map((reference) => { const quote = reference.quotedText ?? reference.quote; return <li key={reference.id}><strong>原文</strong> {quote}<button type="button" onClick={() => onFocusEvidence(quote)}>在原文中定位</button></li> })}</ul> : <small>系统推测 · 原文未提供可定位依据</small>}</details>
    <footer className="review-item-actions"><button className="text-button remove" type="button" aria-describedby={channelId} onClick={() => onReject(item.id)}><Trash2 size={14} />不需要</button><button className="secondary-button" type="button" aria-describedby={channelId} disabled={item.selected === false || confirming} onClick={() => onConfirm(item.id)}><Check size={15} />加入任务</button></footer>
  </article>
}
