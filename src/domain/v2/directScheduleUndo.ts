import { applyDomainCommitPlan, type DomainCommitPlan } from './domainCommit'
import { workspaceSnapshotHash } from './migration'
import type { CanonicalWorkspaceRepository } from './repository'
import type { ExtractionDraft, JsonValue, WorkspaceV8 } from './types'
import { validateWorkspaceV8 } from './validators/workspaceValidator'

export interface DirectScheduleBatch {
  draftId: string
  sourceId: string
  taskIds: string[]
  eventIds: string[]
  eventAdjusted?: boolean
  createdAt: string
}

function changed(): never {
  throw new Error('DIRECT_SCHEDULE_CHANGED')
}

function scopedIds(ids: JsonValue, prefix: string): ids is string[] {
  return Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.startsWith(prefix))
}

// A receipt is a display index and a change detector, never an instruction
// to delete IDs supplied by an imported workspace.
function receipt(draft: ExtractionDraft) {
  const row = draft.legacyData?.directSchedule
  if (!row || typeof row !== 'object' || Array.isArray(row)
    || typeof row.createdAt !== 'string' || typeof row.sourceId !== 'string'
    || typeof row.stamp !== 'string' || typeof row.operationId !== 'string'
    || !draft.commitOperationIds.includes(row.operationId)
    || !scopedIds(row.taskIds, 'task:' + draft.id + ':')
    || !scopedIds(row.eventIds, 'event:' + draft.id + ':')
    || !(row.taskIds.length + row.eventIds.length)) return null
  return {
    batch: {
      draftId: draft.id, sourceId: row.sourceId, createdAt: row.createdAt,
      taskIds: row.taskIds, eventIds: row.eventIds,
    },
    operationId: row.operationId, stamp: row.stamp,
  }
}

export function directScheduleBatches(workspace: WorkspaceV8): DirectScheduleBatch[] {
  const adjusted = new Set(workspace.historyRecords.filter(row =>
    row.entityType === 'event' && row.actor === 'user' && row.action !== 'created').map(row => row.entityId))
  return workspace.extractionDrafts.flatMap(draft => {
    const batch = receipt(draft)?.batch
    if (!batch) return []
    return batch.eventIds.some(id => adjusted.has(id)) ? [{ ...batch, eventAdjusted: true }] : [batch]
  })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

function sourceChain(workspace: WorkspaceV8, draftId: string) {
  const draft = workspace.extractionDrafts.find(item => item.id === draftId)
  const run = draft && workspace.recognitionRuns.find(item => item.id === draft.recognitionRunId)
  const version = run && workspace.sourceVersions.find(item => item.id === run.sourceVersionId)
  const source = version && workspace.sources.find(item => item.id === version.sourceId)
  if (!draft?.result || run?.status !== 'succeeded' || !version || !source || source.currentVersionId !== version.id
    || workspace.recognitionRuns.some(other => other.sourceVersionId === version.id && other !== run && other.status !== 'failed')) changed()
  return { source, version, run, draft }
}

// DomainCommitPlan namespaces every created record by draft. Reconstruct
// that precise set locally, including only the creation history of its rows.
function ownedRows(workspace: WorkspaceV8, draftId: string): DomainCommitPlan['create'] {
  const owned = (kind: string) => (row: { id: string }) => row.id.startsWith(kind + ':' + draftId + ':')
  const rows = {
    projects: workspace.projects.filter(owned('project')),
    milestones: workspace.milestones.filter(owned('milestone')),
    workPackages: workspace.workPackages.filter(owned('work-package')),
    tasks: workspace.tasks.filter(owned('task')),
    materials: workspace.materials.filter(owned('material')),
    timePoints: workspace.timePoints.filter(owned('time')),
    events: workspace.events.filter(owned('event')),
    evidenceRefs: workspace.evidenceRefs.filter(owned('evidence')),
  }
  const ids = new Set(Object.values(rows).flat().map(row => row.id))
  const historyRecords = workspace.historyRecords.filter(row =>
    ids.has(row.entityId) && row.action === 'created' && row.id === 'history:' + row.entityId + ':created')
  return { ...rows, historyRecords }
}

function stamp(chain: ReturnType<typeof sourceChain>, rows: DomainCommitPlan['create']) {
  const { draft } = chain
  return workspaceSnapshotHash({
    ...chain, draft: { ...draft, legacyData: { ...draft.legacyData, directSchedule: null } }, rows,
  })
}

export function commitDirectSchedule(
  repository: CanonicalWorkspaceRepository, plan: DomainCommitPlan, snapshot: WorkspaceV8,
): Promise<WorkspaceV8> {
  return repository.transaction(directScheduleMutation(plan, snapshot))
}

// Date completion uses this same guarded mutation inside the transaction
// that records the user's new date, so neither half can be saved alone.
export function directScheduleMutation(plan: DomainCommitPlan, snapshot: WorkspaceV8) {
  return (current: WorkspaceV8): WorkspaceV8 => {
    const chain = sourceChain(current, plan.draftId)
    const { draft, source, version } = chain
    if (receipt(draft)?.operationId === plan.operationId) return current
    if (JSON.stringify(chain) !== JSON.stringify(sourceChain(snapshot, plan.draftId))
      || source.id !== plan.sourceId || version.id !== plan.sourceVersionId
      || source.status !== 'needs_review' || draft.status !== 'needs_review' || draft.legacyData?.directScheduleUndoneAt
      || draft.commitOperationIds.length || draft.acceptedEntityTempIds.length || draft.rejectedEntityTempIds.length
      || !(plan.create.tasks.length + plan.create.events.length)
      || Object.values(ownedRows(current, draft.id)).some(rows => rows.length)) changed()
    const createdAt = new Date().toISOString()
    const next = applyDomainCommitPlan(current, plan, createdAt)
    const rows = ownedRows(next, draft.id)
    if (JSON.stringify(rows) !== JSON.stringify(plan.create)) changed()
    const directSchedule = {
      sourceId: source.id, createdAt, operationId: plan.operationId,
      taskIds: rows.tasks.map(row => row.id), eventIds: rows.events.map(row => row.id),
      stamp: stamp(sourceChain(next, draft.id), rows),
    }
    return {
      ...next,
      extractionDrafts: next.extractionDrafts.map(row => row.id !== draft.id ? row
        : { ...row, legacyData: { ...row.legacyData, directSchedule } }),
    }
  }
}

export function undoDirectSchedule(repository: CanonicalWorkspaceRepository, draftId: string): Promise<WorkspaceV8> {
  return repository.transaction(current => {
    const chain = sourceChain(current, draftId)
    const { draft, source, version } = chain
    const stored = receipt(draft)
    const rows = ownedRows(current, draftId)
    if (!stored || stored.stamp !== stamp(chain, rows) || stored.batch.sourceId !== source.id
      || stored.batch.createdAt !== draft.updatedAt
      || JSON.stringify(stored.batch.taskIds) !== JSON.stringify(rows.tasks.map(item => item.id))
      || JSON.stringify(stored.batch.eventIds) !== JSON.stringify(rows.events.map(item => item.id))) changed()

    const ids = new Set(Object.values(rows).flat().map(row => row.id))
    // Nested proposal changes and pending project choices are outside the
    // graph validator's normal foreign-key checks.
    if (current.changeProposals.some(proposal => proposal.changes.some(item => item.entityId && ids.has(item.entityId)))
      || current.extractionDrafts.some(other => other !== draft && ids.has(other.result?.projectMatch.matchedProjectId ?? ''))) changed()
    const keep = (row: { id: string }) => !ids.has(row.id)
    const now = new Date().toISOString()
    const next: WorkspaceV8 = {
      ...current, savedAt: now,
      projects: current.projects.filter(keep), milestones: current.milestones.filter(keep),
      workPackages: current.workPackages.filter(keep), tasks: current.tasks.filter(keep),
      materials: current.materials.filter(keep), timePoints: current.timePoints.filter(keep),
      events: current.events.filter(keep), evidenceRefs: current.evidenceRefs.filter(keep),
      historyRecords: [...current.historyRecords.filter(keep), {
        id: 'history:' + draftId + ':direct-undone', entityType: 'extraction_draft', entityId: draftId,
        action: 'undone', fieldName: 'directSchedule', actor: 'user', reason: '撤销本次整理，保留原文和建议',
        sourceVersionId: version.id, changedAt: now, before: { ...stored.batch }, after: null,
      }],
      sources: current.sources.map(row => row !== source ? row : { ...row, status: 'needs_review', updatedAt: now }),
      extractionDrafts: current.extractionDrafts.map(row => row !== draft ? row : {
        ...row, status: 'needs_review', updatedAt: now,
        acceptedEntityTempIds: [], rejectedEntityTempIds: [], commitOperationIds: [],
        legacyData: { ...row.legacyData, directSchedule: null, directScheduleUndoneAt: now },
      }),
    }
    // Never cascade into reminders, subsequent edits, or other batches.
    if (!validateWorkspaceV8(next).valid) changed()
    return next
  })
}
