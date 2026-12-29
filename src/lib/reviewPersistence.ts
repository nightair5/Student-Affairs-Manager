import { mergeLegacyViewIntoWorkspaceV8 } from '../domain/v2/legacyView'
import type { CanonicalWorkspaceRepository } from '../domain/v2/repository'
import { isMaterialMirror, updatedMaterials } from './sharedMaterials'
import { updatedReminderRecords } from './reviewReminders'
import { updatedTimePoints } from './reviewDeadlines'
import { appendTaskEdits } from './taskEditHistory'
import type { WorkspaceData } from '../types'

type Rows = Pick<WorkspaceData, 'tasks' | 'sources' | 'drafts' | 'projects'>
type Snapshot = { view: WorkspaceData; rows: Rows }
const preferences = ['courseBlocks', 'integrations', 'knowledgeSettings', 'recognitionFeedback', 'migrationLog', 'legacyData'] as const

function changed<T extends { id: string }>(previous: T[], next: T[], projected: T[],
  reflected?: (before: T | undefined, after: T) => boolean) {
  if (previous === next) return []
  const byId = new Map(previous.map(item => [item.id, item]))
  const ids = new Set(next.filter(item => {
    const before = byId.get(item.id)
    return before !== item && !reflected?.(before, item)
  }).map(item => item.id))
  return projected.filter(item => ids.has(item.id))
}

// Compare React state before the compatibility projection creates new objects.
// Only the changed rows should reach the merge. Reading a draft is not an edit
// to previously confirmed tasks, deadlines, reminders or material versions.
export function createReviewPersistence(
  repository: Pick<CanonicalWorkspaceRepository, 'transaction'>,
  initialize: (view: WorkspaceData) => Promise<void>,
) {
  let saved: Snapshot | undefined
  return {
    loaded(view?: WorkspaceData) {
      saved = view && { view, rows: view }
    },
    // The caller serializes autosave, explicit flush and import. A failed
    // transaction must leave the baseline intact so a retry includes the edit.
    async save(view: WorkspaceData, rows: Rows) {
      const previous = saved
      if (!previous) {
        await initialize(view)
      } else {
        const tasks = changed(previous.rows.tasks, rows.tasks, view.tasks, isMaterialMirror)
        const drafts = changed(previous.rows.drafts, rows.drafts, view.drafts)
        const sources = changed(previous.rows.sources, rows.sources, view.sources)
        const projects = changed(previous.rows.projects, rows.projects, view.projects)
        const changedPreferences = preferences.some(key => previous.view[key] !== view[key])
        if (!tasks.length && !drafts.length && !sources.length && !projects.length && !changedPreferences) return
        const edits: WorkspaceData = {
          ...view, tasks, drafts, sources, projects,
          materialItems: [],
          reminderRecords: [],
        }
        await repository.transaction(current => {
          const merged = mergeLegacyViewIntoWorkspaceV8(current, edits)
          // The review UI can archive a source, but never edits past versions.
          // A task projection may repeat the same material for each owner.
          // Apply just the changed fields to its single canonical record.
          return {
            ...merged, sourceVersions: current.sourceVersions,
            timePoints: updatedTimePoints(current, previous.rows.tasks, rows.tasks),
            reminderRecords: updatedReminderRecords(current, previous.rows.tasks, rows.tasks),
            historyRecords: tasks.length ? appendTaskEdits(current, previous.rows.tasks, rows.tasks) : current.historyRecords,
            materials: updatedMaterials(current, previous.rows.tasks, rows.tasks),
          }
        })
      }
      if (saved === previous) saved = { view, rows }
    },
  }
}
