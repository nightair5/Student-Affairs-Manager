import { directScheduleMutation } from '../domain/v2/directScheduleUndo'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import type { CanonicalWorkspaceRepository } from '../domain/v2/repository'
import type { ExtractionDraft } from '../types'
import { applyDaySchedule, daySchedule } from './daySchedule'
import { directSchedulePlan } from './directSchedulePlan'
import { reviewDraft } from './reviewState'

// A shortcut for a single, untouched group only. Other selections, projects,
// conflicts or edits belong in the full review panel.
export function pendingDay(draft: ExtractionDraft, source: string) {
  const result = draft.recognitionResult
  if (!result || draft.status !== '待确认' || draft.workflowStatus !== 'needs_review'
    || result.events.length || result.milestones.length || result.conflicts.length
    || !['standalone_task', 'uncertain'].includes(result.projectMatch.decision)
    || result.ambiguities.some(note => !/^(?:日期|日程日期|日程月份|月份|截止时间|时间|上传渠道|提交渠道)$/u.test(note.field))
    || draft.items.some(item => item.status !== '待确认' || !item.selected || item.history?.length)
    || draft.items.length < 2) return
  const schedule = daySchedule(draft, source)
  return schedule?.items.length === draft.items.length ? schedule : undefined
}

export function completeDay(
  repo: CanonicalWorkspaceRepository, displayed: ExtractionDraft, original: string, month: string,
) {
  return repo.transaction(current => {
    const record = current.extractionDrafts.find(row => row.id === displayed.id)
    const run = current.recognitionRuns.find(row => row.id === record?.recognitionRunId)
    const version = current.sourceVersions.find(row => row.id === run?.sourceVersionId)
    const source = current.sources.find(row => row.id === displayed.sourceId)
    if (!record || record.updatedAt !== displayed.updatedAt || version?.sourceId !== displayed.sourceId
      || !source || source.currentVersionId !== version.id
      || !original || version?.rawText !== original || record.legacyData?.directScheduleUndoneAt
      || JSON.stringify(record.result) !== JSON.stringify(displayed.recognitionResult)) {
      throw new Error('DIRECT_SCHEDULE_CHANGED')
    }
    const view = workspaceV8ToLegacyView(current)
    const stored = view.drafts.find(row => row.id === displayed.id)
    if (!stored) throw new Error('DIRECT_SCHEDULE_CHANGED')
    const draft = reviewDraft(stored, record, view.recognitionFeedback, view.events)
    const group = pendingDay(draft, original)
    if (!group || JSON.stringify(group) !== JSON.stringify(pendingDay(displayed, original))) {
      throw new Error('DIRECT_SCHEDULE_CHANGED')
    }
    const corrected = applyDaySchedule(draft, original, month)
    if (corrected.error || !corrected.feedback) throw new Error('INVALID_SCHEDULE_DATE')
    const feedback = [...view.recognitionFeedback, corrected.feedback]
    // Mirror the existing review form's draft and feedback edits only.
    // All accepted entities, evidence and their history come from the plan.
    const edited = mergeLegacyViewIntoWorkspaceV8(current, {
      ...view, drafts: [corrected.draft], recognitionFeedback: feedback,
      sources: [], tasks: [], projects: [], materialItems: [], reminderRecords: [],
    })
    const snapshot = {
      ...current, extractionDrafts: edited.extractionDrafts,
      preferences: { ...current.preferences, legacyData: { ...current.preferences.legacyData,
        recognitionFeedback: edited.preferences.legacyData!.recognitionFeedback } },
    }
    const { plan, remaining } = directSchedulePlan(snapshot, corrected.draft, view.events, feedback)
    if (!plan || remaining || plan.create.tasks.length !== group.items.length || plan.create.events.length) {
      throw new Error('DIRECT_SCHEDULE_REVIEW_REQUIRED')
    }
    return directScheduleMutation(plan, snapshot)(snapshot)
  })
}
