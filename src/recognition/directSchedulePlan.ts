import type { WorkspaceV8 } from '../domain/v2/types'
import { isDateOnly, isValidTimeZone, parseBusinessDateTime } from '../lib/timeSemantics'
import type { Event, ExtractionDraft, RecognitionFeedbackRecord } from '../types'
import { pendingEvents } from './eventDisposition'
import { validateRecognitionQuality } from './qualityValidator'
import { reviewAudience } from './reviewAudience'
import { buildReviewPlan, reviewPlanInput } from './reviewCommit'
import { isDeadline, reviewTaskTimePoints, tasksOf } from './reviewFacts'
import { reviewSelection } from './reviewSelection'
import type { EventSuggestion, RecognitionResult, TaskSuggestionV2, TimePointSuggestionV2 } from './types'

type DirectResult = { plan: ReturnType<typeof buildReviewPlan> | null; remaining: number; reason: string }

// Match the existing low-confidence boundary in the review screen.
const minimumConfidence = 0.55

// Validate the source version, never a title or a shortened source preview.
// A broken citation or a disputed deadline affects only its own dependants.
function eligibleEntries(result: RecognitionResult, text: string) {
  const invalid = new Set(validateRecognitionQuality(result, text).issues
    .filter(issue => issue.severity === 'error').map(issue => issue.entityId))
  const conflicts = result.conflicts.filter(issue => issue.requiresDecision && issue.type !== 'project_match')
  const points = new Map(result.timePoints.map(point => [point.tempId, point]))
  // An action and its date can be cited separately. A shared heading must not
  // transfer a warning anchored to one action onto every sibling in the notice.
  const owners = new Map<string, Set<string>>()
  const actionRefs = new Set<string>()
  for (const entry of [...tasksOf(result), ...result.events]) {
    for (const id of entry.evidenceIds) actionRefs.add(id)
    const times = 'actionVerb' in entry ? reviewTaskTimePoints(result, entry.tempId)
      : [points.get(entry.startTimePointTempId ?? ''), points.get(entry.endTimePointTempId ?? '')]
    const refs = [...entry.evidenceIds, ...times.flatMap(point => point?.evidenceIds ?? [])]
    for (const id of refs) {
      const entries = owners.get(id) ?? new Set<string>()
      entries.add(entry.tempId)
      owners.set(id, entries)
    }
  }
  // A shared generic title is context when the same warning also cites a
  // distinct action. Keep headings naming a role, date or condition in scope.
  const headings = new Set(result.evidence.filter(ref => ref.field === 'title'
    && !invalid.has(ref.id) && (owners.get(ref.id)?.size ?? 0) > 1
    && /^(?:活动|课程|比赛|会议|项目|申请|报名|讲座|赛事|工作|日程)?(?:通知|公告|安排|提醒)$/u
      .test((ref.quotedText || ref.quote || '').trim())).map(ref => ref.id))
  function scoped<T extends { evidenceIds: string[] }>(note: T): T {
    if (!note.evidenceIds.some(id => headings.has(id))
      || !note.evidenceIds.some(id => actionRefs.has(id) && !invalid.has(id) && owners.get(id)?.size === 1)) return note
    return { ...note, evidenceIds: note.evidenceIds.filter(id => !headings.has(id)) }
  }
  const audience = { ...result, ambiguities: result.ambiguities.map(scoped) }
  const scopedConflicts = conflicts.map(scoped)
  const unresolved = new Set<string>()
  for (const note of result.ambiguities) {
    if (!/提交要求|交付推断|暂定时间|时间含义|适用条件/u.test(note.field)) continue
    const cited = note.evidenceIds.flatMap(id => owners.get(id) ?? [])
    const specific = cited.filter(entries => entries.size === 1)
    for (const entries of specific.length ? specific : cited) {
      for (const id of entries) unresolved.add(id)
    }
  }
  const supported = (entry: { tempId: string; evidenceIds: string[] }) =>
    !invalid.has(entry.tempId) && entry.evidenceIds.every(id => !invalid.has(id))
    && !scopedConflicts.some(issue => issue.entityTempIds.includes(entry.tempId)
      || (!issue.entityTempIds.length && (!issue.evidenceIds.length || issue.evidenceIds.some(id => entry.evidenceIds.includes(id)))))

  function clearTime(point?: TimePointSuggestionV2) {
    if (!point?.normalizedValue || point.selected === false || point.needsConfirmation
      || !supported(point) || point.confidence < minimumConfidence) return false
    if (point.precision === 'date_only') return point.isAllDay && isDateOnly(point.normalizedValue)
    return point.precision === 'exact' && !point.isAllDay && isDateOnly(point.normalizedValue.slice(0, 10))
      && isValidTimeZone(point.timezone) && !!parseBusinessDateTime(point.normalizedValue, point.timezone)
  }

  function explicit(entry: EventSuggestion | TaskSuggestionV2) {
    return entry.inferenceLevel === 'explicit' && entry.selected !== false && entry.confidence >= minimumConfidence
      && !!entry.title.trim() && supported(entry) && !reviewAudience(audience, entry.evidenceIds)
      && !unresolved.has(entry.tempId)
  }

  // An unchecked, undated publication of results can have a reverse link
  // to a submission with its own due date. Require separate source sentences
  // and a self-contained instruction, never a result-relative deadline.
  function separateAnnouncement(task: TaskSuggestionV2, point: TimePointSuggestionV2, due?: TimePointSuggestionV2) {
    if (!due || !due.rawText.trim() || !task.timePointTempIds.includes(due.tempId)
      || point.type !== 'result_announcement' || point.selected !== false || !point.needsConfirmation
      || point.normalizedValue || !supported(point) || task.timePointTempIds.includes(point.tempId)
      || point.evidenceIds.some(id => task.evidenceIds.includes(id) || due.evidenceIds.includes(id))) return false
    const sentences = text.split(/[。；;！？\n]+/u).map(line => line.trim()).filter(Boolean)
    const instruction = sentences.filter(line => line.includes(task.actionVerb) && line.includes(task.actionObject))
    if (instruction.length !== 1 || !instruction[0].includes(due.rawText)
      || /(?:公布|公示|发布|确认|通知|结果|名单|入围|录取|通过|获选|中签|收到|如果|若|之后|以后)/u.test(instruction[0])) return false
    return result.evidence.some(ref => {
      const quote = (ref.quotedText || ref.quote || '').replace(/[。；;！\n]+$/u, '').trim()
      return point.evidenceIds.includes(ref.id) && sentences.includes(quote)
        && /(?:结果|名单).{0,12}(?:公布|发布|公示)$/u.test(quote)
    })
  }

  return {
    task(task: TaskSuggestionV2, validEndpoints: ReadonlySet<string>) {
      if (!explicit(task) || !task.actionVerb.trim() || !task.actionObject.trim()) return false
      const dates = reviewTaskTimePoints(result, task.tempId)
      const deadlines = dates.filter(isDeadline)
      if (deadlines.length > 1 || !dates.every(point => clearTime(point)
        || separateAnnouncement(task, point, deadlines[0]))) return false
      if (task.timePointTempIds.some(id => {
        const point = points.get(id)
        if (point?.type === 'event_start' || point?.type === 'event_end') {
          return !validEndpoints.has(id) || !point.relatedTaskTempIds.includes(task.tempId)
        }
        return !point || (isDeadline(point) && !dates.includes(point))
      })) return false
      return result.materials.every(material => material.selected === false
        || !material.relatedTaskTempIds.includes(task.tempId) || supported(material))
    },
    event(event: EventSuggestion) {
      return explicit(event) && !!event.startTimePointTempId && clearTime(points.get(event.startTimePointTempId))
        && (!event.endTimePointTempId || clearTime(points.get(event.endTimePointTempId)))
    },
  }
}

// Only the explicit "整理并加入" action for a fresh capture calls this function.
// The original draft and its unticked items remain available for optional editing.
export function directSchedulePlan(
  canonical: WorkspaceV8, draft: ExtractionDraft, events: Event[], feedback: RecognitionFeedbackRecord[],
): DirectResult {
  const available = pendingEvents(draft, events, feedback)
  const pending = draft.items.filter(item => item.status === '待确认')
  const total = pending.length + available.length
  const stop = (reason: string): DirectResult => ({ plan: null, remaining: total, reason })
  const record = canonical.extractionDrafts.find(item => item.id === draft.id)
  const run = canonical.recognitionRuns.find(item => item.id === record?.recognitionRunId)
  const source = canonical.sources.find(item => item.id === draft.sourceId)
  const version = canonical.sourceVersions.find(item => item.id === run?.sourceVersionId)
  if (!record?.result || record.status !== 'needs_review' || record.commitOperationIds.length
    || run?.status !== 'succeeded' || source?.status !== 'needs_review' || record.legacyData?.directScheduleUndoneAt
    || record.acceptedEntityTempIds.length || record.rejectedEntityTempIds.length
    || !version?.rawText || version.sourceId !== draft.sourceId || version.id !== source.currentVersionId
    || draft.updatedAt !== record.updatedAt || draft.status !== '待确认') {
    return stop('这份通知已有变化，保留原有安排。')
  }
  if (!total) return stop('原文已保存，未识别到明确的待办或活动。')

  const result = record.result
  const eligible = eligibleEntries(result, version.rawText)
  // Preserve endpoint ordering and all other batch review checks. A bad end
  // time must not prevent an unrelated event from going onto the calendar.
  const validEvents = new Set(reviewSelection(result, []).eventTempIds)
  const selectedEvents = result.events.filter(event => validEvents.has(event.tempId)
    && available.some(item => item.tempId === event.tempId) && eligible.event(event))
  const review = { ...draft, recognitionResult: { ...result, events: selectedEvents } }
  const accepted = new Set<string>()
  const select = (id?: string) => reviewPlanInput({
    ...review, items: pending.filter(item => item.suggestion.id === id || accepted.has(item.suggestion.id)),
  }, events, undefined, feedback)
  // Resolve parents and prerequisites first. Missing links, cycles and
  // unresolved material choices stay in the draft without blocking siblings.
  const validEndpoints = new Set(selectedEvents.flatMap(event =>
    [event.startTimePointTempId, event.endTimePointTempId].filter((id): id is string => !!id)))
  const candidates = tasksOf(result).filter(task => eligible.task(task, validEndpoints)
    && pending.some(item => item.selected !== false && item.suggestion.id === task.tempId))
  let changed
  do {
    changed = false
    for (const task of candidates) {
      if (accepted.has(task.tempId) || (task.parentTempId && !accepted.has(task.parentTempId))
        || task.dependencyTempIds.some(id => !accepted.has(id))) continue
      if (!select(task.tempId).selection) continue
      accepted.add(task.tempId)
      changed = true
    }
  } while (changed && accepted.size < candidates.length)

  const { selection } = select()
  if (!selection || !(selection.taskTempIds.length || selection.eventTempIds.length)) {
    return stop('原文已保存，尚未确定的事项留在草稿中。')
  }
  // An existing or ambiguous project match is never permission to merge.
  const isolated = result.projectMatch.decision === 'existing_project' ? {
    ...canonical, extractionDrafts: canonical.extractionDrafts.map(item => item === record
      ? { ...item, result: { ...result, projectMatch: { ...result.projectMatch, decision: 'standalone_task' as const, matchedProjectId: null } } }
      : item),
  } : canonical
  // Only typed entries have user-provided next actions and categories. Never
  // promote display defaults from the legacy form into the factual graph.
  if (run.provider !== 'manual') selection.taskOverrides = {}
  try {
    const plan = buildReviewPlan(isolated, draft.id, selection)
    const remaining = total - plan.create.tasks.length - plan.create.events.length
    return { plan, remaining, reason: remaining ? '其余事项留在草稿中，可随时补充。' : '' }
  } catch {
    return stop('事项之间的关联需要核对，原文和草稿已保存。')
  }
}
