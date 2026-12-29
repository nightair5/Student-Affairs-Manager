import type { Material as SavedMaterial, WorkspaceV8 } from '../domain/v2/types'
import type { Material, MaterialStatus, Task } from '../types'
import { isMaterialSatisfied, materialStatusFromLegacy } from './domainEntities'

const statusOf = (item: Material) => materialStatusFromLegacy(item.done, item.status)
type Change = { name?: string; status?: MaterialStatus }

function differences(before: Material[], after: Material[]) {
  const changes = new Map<string, Change>()
  if (before === after) return changes
  const byId = new Map(before.map(m => [m.id, m]))
  for (const item of after) {
    const old = byId.get(item.id)
    if (!old || old === item) continue
    const status = statusOf(item)
    const change: Change = {}
    if (item.name !== old.name) change.name = item.name
    if (status !== statusOf(old)) change.status = status
    if (change.name !== undefined || change.status !== undefined) changes.set(item.id, change)
  }
  return changes
}

// A reflected row updates the display only. If the task also acquired its own
// edit before the save, it must still be written and its history preserved.
const reflected = new WeakSet<Task>()

export function isMaterialMirror(previous: Task | undefined, next: Task) {
  return !!previous && reflected.has(next) && previous.history === next.history && previous.updatedAt === next.updatedAt
    && Object.keys(previous).length === Object.keys(next).length
    && (Object.keys(next) as (keyof Task)[]).every(key => key === 'materials' || previous[key] === next[key])
}

export function syncSharedMaterials(tasks: Task[], previous: Task, updated: Task): Task[] {
  if (previous.id !== updated.id || previous === updated || !tasks.some(t => t.id === previous.id)) return tasks
  const changes = differences(previous.materials, updated.materials)
  return tasks.map(task => {
    const owner = task.id === previous.id
    if (owner && task.materials === previous.materials) return updated
    if (!changes.size || !task.materials.some(m => changes.has(m.id))) {
      return owner ? { ...updated, materials: task.materials } : task
    }
    const materials = task.materials.map(item => {
      const change = changes.get(item.id)
      if (!change) return item
      return { ...item, ...change, ...(change.status && { done: isMaterialSatisfied(false, change.status) }) }
    })
    if (owner) return { ...updated, materials }
    const copy = { ...task, materials }
    reflected.add(copy)
    return copy
  })
}

// The compatibility view has one row per owner, potentially including stale
// siblings. Compare each owner to itself and merge only the fields it edited.
export function updatedMaterials(current: WorkspaceV8, previous: Task[], next: Task[]): SavedMaterial[] {
  if (previous === next) return current.materials
  const initial = new Map(previous.map(t => [t.id, t]))
  const stored = new Map(current.materials.map(m => [m.id, m]))
  const edits = new Map<string, Change & { updatedAt: string }>()
  for (const task of next) {
    const prior = initial.get(task.id)
    if (!prior || prior.materials === task.materials || isMaterialMirror(prior, task)) continue
    for (const [id, change] of differences(prior.materials, task.materials)) {
      const saved = stored.get(id)
      if (!saved || !saved.relatedTaskIds.includes(task.id)) throw new Error('TASK_MATERIAL_OWNER_MISSING')
      const before = prior.materials.find(m => m.id === id)!
      const pending = edits.get(id)
      if (change.name !== undefined && (pending?.name !== undefined && pending.name !== change.name
        || saved.name !== before.name && saved.name !== change.name)) throw new Error('TASK_MATERIAL_CONFLICT')
      if (change.status !== undefined && (pending?.status !== undefined && pending.status !== change.status
        || saved.status !== statusOf(before) && saved.status !== change.status)) throw new Error('TASK_MATERIAL_CONFLICT')
      const updatedAt = pending && Date.parse(pending.updatedAt) > Date.parse(task.updatedAt) ? pending.updatedAt : task.updatedAt
      edits.set(id, { ...pending, ...change, updatedAt })
    }
  }
  if (!edits.size) return current.materials
  return current.materials.map(material => {
    const edit = edits.get(material.id)
    if (!edit || (edit.name ?? material.name) === material.name && (edit.status ?? material.status) === material.status) return material
    return { ...material, ...edit, version: material.version + 1 }
  })
}
