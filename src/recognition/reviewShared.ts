import type { DomainCommitSelection } from '../domain/v2/domainCommit'
import { workspaceSnapshotHash } from '../domain/v2/migration'
import type { WorkspaceV8 } from '../domain/v2/types'
import { tasksOf } from './reviewSelection'

function remap(ids: string[], aliases: Map<string, string>) {
  return ids.map(id => aliases.get(id) ?? id)
}

// Domain commits only append records. When a later batch needs a previously
// saved fact, its new owners need a separate record to keep both batches intact.
// Only the plan builder sees this copy. Apply its plan to the original workspace.
export function isolatedReviewFacts(
  workspace: WorkspaceV8, draftId: string, requested: DomainCommitSelection,
): { workspace: WorkspaceV8; selection: DomainCommitSelection } {
  const draft = workspace.extractionDrafts.find(entry => entry.id === draftId)
  const original = { workspace, selection: requested }
  if (!draft?.result || !draft.acceptedEntityTempIds.length) return original
  const result = structuredClone(draft.result)
  const selectedTasks = new Set(requested.taskTempIds)
  const events = result.events.filter(event => requested.eventTempIds.includes(event.tempId))
  const taskId = (id: string) => 'task:' + draftId + ':' + id
  const eventId = (id: string) => 'event:' + draftId + ':' + id
  const storedTasks = new Set(workspace.tasks.map(task => task.id))
  const storedEvents = new Map(workspace.events.map(event => [event.id, event]))
  const reserved = new Set([
    ...tasksOf(result), ...result.materials, ...result.timePoints, ...result.events,
    ...result.milestones, ...result.milestones.flatMap(stage => stage.workPackages),
  ].map(entry => entry.tempId))
  const materials = new Map<string, string>()
  const times = new Map<string, string>()
  let changed = false

  function isolate(kind: 'material' | 'time', entry: { tempId: string; relatedTaskTempIds: string[] }, endpointOf: string[]) {
    // A confirmed prerequisite may be included in the plan for validation.
    // It must not inherit a new attachment or date from the requested tasks.
    const owners = entry.relatedTaskTempIds.filter(id => selectedTasks.has(id))
    if (owners.length !== entry.relatedTaskTempIds.length) changed = true
    entry.relatedTaskTempIds = owners
    const records = kind === 'material' ? workspace.materials : workspace.timePoints
    const prefix = kind + ':' + draftId + ':'
    const saved = records.find(record => record.id === prefix + entry.tempId)
    if (!saved) return

    const missingTasks = owners.filter(id => !saved.relatedTaskIds.includes(taskId(id)))
    const missingEvents = endpointOf.filter(id => {
      const event = storedEvents.get(eventId(id))
      return event?.startTimePointId !== saved.id && event?.endTimePointId !== saved.id
    })
    if (!missingTasks.length && !missingEvents.length) return
    const pendingTasks = missingTasks.filter(id => !storedTasks.has(taskId(id)))
    const pendingEvents = missingEvents.filter(id => !storedEvents.has(eventId(id)))
    const retry = !pendingTasks.length && !pendingEvents.length
    const taskIds = retry ? missingTasks : pendingTasks
    const eventIds = retry ? missingEvents : pendingEvents
    // Derive the same alias for the same batch, including a retry after save.
    const hash = workspaceSnapshotHash([entry.tempId, [...taskIds].sort(), [...eventIds].sort()])
    const base = 'shared-' + kind + '-' + hash.slice(-8)
    let alias = base
    let index = 1
    // A previous user edit can leave a reserved name in canonical records
    // even after that name is no longer present in the recognition draft.
    while (true) {
      const existing = records.find(record => record.id === prefix + alias)
      if (!reserved.has(alias)) {
        if (!existing) {
          if (retry) return
          break
        }
        if (retry && existing.relatedTaskIds.length === taskIds.length
          && taskIds.every(id => existing.relatedTaskIds.includes(taskId(id)))
          && eventIds.every(id => {
            const event = storedEvents.get(eventId(id))
            return event?.startTimePointId === existing.id || event?.endTimePointId === existing.id
          })) break
      }
      alias = base + '-' + index++
    }
    reserved.add(alias)
    const aliases = kind === 'material' ? materials : times
    aliases.set(entry.tempId, alias)
    entry.tempId = alias
    entry.relatedTaskTempIds = taskIds
    changed = true
  }

  for (const material of result.materials) {
    if (requested.materialTempIds.includes(material.tempId)) isolate('material', material, [])
  }
  for (const point of result.timePoints) {
    if (!requested.timePointTempIds.includes(point.tempId)) continue
    const endpoints = events.filter(event => event.startTimePointTempId === point.tempId || event.endTimePointTempId === point.tempId)
    isolate('time', point, endpoints.map(event => event.tempId))
    point.relatedMaterialTempIds = remap(point.relatedMaterialTempIds, materials)
  }
  if (!changed) return original
  for (const task of tasksOf(result)) {
    if (!selectedTasks.has(task.tempId)) continue
    task.materialTempIds = remap(task.materialTempIds, materials)
    task.timePointTempIds = remap(task.timePointTempIds, times)
  }
  for (const event of events) {
    if (event.startTimePointTempId) event.startTimePointTempId = times.get(event.startTimePointTempId) ?? event.startTimePointTempId
    if (event.endTimePointTempId) event.endTimePointTempId = times.get(event.endTimePointTempId) ?? event.endTimePointTempId
  }
  return {
    workspace: { ...workspace, extractionDrafts: workspace.extractionDrafts.map(item => item === draft ? { ...item, result } : item) },
    selection: {
      ...requested, materialTempIds: remap(requested.materialTempIds, materials), timePointTempIds: remap(requested.timePointTempIds, times),
    },
  }
}
