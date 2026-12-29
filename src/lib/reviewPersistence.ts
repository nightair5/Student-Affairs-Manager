import { mergeLegacyViewIntoWorkspaceV8 } from '../domain/v2/legacyView'
import type { CanonicalWorkspaceRepository } from '../domain/v2/repository'
import { updatedTimePoints } from './reviewDeadlines'
import { appendTaskEdits } from './taskEditHistory'
import type { WorkspaceData } from '../types'

type Rows = Pick<WorkspaceData, 'tasks' | 'sources' | 'drafts' | 'projects'>
type Snapshot = { view: WorkspaceData; rows: Rows }
const preferences = ['courseBlocks', 'integrations', 'knowledgeSettings', 'recognitionFeedback', 'migrationLog', 'legacyData'] as const

function changed<T extends { id: string }>(previous: T[], next: T[], projected: T[]) {
  if (previous === next) return []
  const byId = new Map(previous.map(item => [item.id, item]))
  const ids = new Set(next.filter(item => byId.get(item.id) !== item).map(item => item.id))
  return projected.filter(item => ids.has(item.id))
}

function childEdits(previous: Rows, next: Rows, taskIds: Set<string>) {
  const materials = new Set<string>()
  const reminders = new Set<string>()
  const old = new Map(previous.tasks.map(t => [t.id, t]))
  for (const task of next.tasks) {
    if (!taskIds.has(task.id)) continue
    const prior = old.get(task.id)
    const previousMaterials = new Map(prior?.materials.map(m => [m.id, m]))
    const previousReminders = new Map(prior?.reminders.map(r => [r.id, r]))
    for (const item of task.materials) {
      const was = previousMaterials.get(item.id)
      if (!was || was.name !== item.name || was.done !== item.done || was.status !== item.status) materials.add(item.id)
    }
    for (const item of task.reminders) {
      const was = previousReminders.get(item.id)
      if (!was || was.enabled !== item.enabled || was.scheduledAt !== item.scheduledAt || was.channel !== item.channel) reminders.add(item.id)
    }
  }
  return { materials, reminders }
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
        const tasks = changed(previous.rows.tasks, rows.tasks, view.tasks)
        const drafts = changed(previous.rows.drafts, rows.drafts, view.drafts)
        const sources = changed(previous.rows.sources, rows.sources, view.sources)
        const projects = changed(previous.rows.projects, rows.projects, view.projects)
        const changedPreferences = preferences.some(key => previous.view[key] !== view[key])
        if (!tasks.length && !drafts.length && !sources.length && !projects.length && !changedPreferences) return
        const children = childEdits(previous.rows, rows, new Set(tasks.map(task => task.id)))
        const edits: WorkspaceData = {
          ...view, tasks, drafts, sources, projects,
          materialItems: view.materialItems.filter(item => children.materials.has(item.id)),
          reminderRecords: view.reminderRecords.filter(item => children.reminders.has(item.id)),
        }
        await repository.transaction(current => {
          const merged = mergeLegacyViewIntoWorkspaceV8(current, edits)
          // The review UI can archive a source, but never edits past versions.
          // Legacy merge also checks task.materials when a top-level row is
          // absent. An untouched material must retain its full canonical value.
          const updates = new Map(merged.materials.map(item => [item.id, item]))
          return {
            ...merged, sourceVersions: current.sourceVersions,
            timePoints: updatedTimePoints(current, previous.rows.tasks, rows.tasks),
            historyRecords: tasks.length ? appendTaskEdits(current, previous.rows.tasks, rows.tasks) : current.historyRecords,
            materials: current.materials.map(item => children.materials.has(item.id) ? updates.get(item.id) ?? item : item),
          }
        })
      }
      if (saved === previous) saved = { view, rows }
    },
  }
}
