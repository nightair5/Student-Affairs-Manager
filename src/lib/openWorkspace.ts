import { demoSources, demoTasks } from '../data/demo'
import type { WorkspaceData } from '../types'
import { loadWorkspace, storageKeys, type HydratedWorkspace, type StorageAdapter } from './storage'
import { createWorkspaceData } from './workspace'
import { isPublicSite } from './siteStorage'

const childLists = ['materials', 'reminders', 'history', 'sourceIds', 'dependencies'] as const

function intactTask(row: unknown, task: HydratedWorkspace['tasks'][number]) {
  if (!row || typeof row !== 'object') return false
  return childLists.every(key => {
    if (!Object.hasOwn(row, key)) return true
    const list: unknown = Reflect.get(row, key)
    return Array.isArray(list) && list.length === task[key].length
  })
}

// loadWorkspace tolerates partial legacy snapshots. Bootstrap must not persist a
// filtered subset or promote a stale v1 snapshot over a broken v2 record.
function completeLegacy(raw: ReadonlyMap<string, string>, migrated: HydratedWorkspace) {
  const current = raw.get(storageKeys.workspace)
  if (migrated.origin !== (current === undefined ? 'legacy' : 'current')) return false
  try {
    const original: unknown = current === undefined ? {
      tasks: JSON.parse(raw.get(storageKeys.legacyTasks) ?? '[]'),
      sources: JSON.parse(raw.get(storageKeys.legacySources) ?? '[]'),
    } : JSON.parse(current)
    return original !== null && typeof original === 'object'
      && 'tasks' in original && Array.isArray(original.tasks) && original.tasks.length === migrated.tasks.length
      && original.tasks.every((row: unknown, index: number) => intactTask(row, migrated.tasks[index]))
      && 'sources' in original && Array.isArray(original.sources) && original.sources.length === migrated.sources.length
  } catch {
    return false
  }
}

// A missing record is a first run. A failed read must never initialize a workspace.
export async function openWorkspace(
  read: () => Promise<WorkspaceData | null>,
  save: (view: WorkspaceData) => Promise<void>,
  active: () => boolean,
  legacyStorage: () => StorageAdapter = () => window.localStorage,
) {
  const saved = await read()
  if (!active()) return
  if (saved) return saved
  if (isPublicSite) {
    const empty = createWorkspaceData([], [])
    await save(empty)
    return active() ? empty : undefined
  }

  const storage = legacyStorage()
  const raw = new Map<string, string>()
  const legacy = loadWorkspace([], [], {
    getItem(key) {
      if (key !== storageKeys.workspace && raw.has(storageKeys.workspace)) return null
      const value = storage.getItem(key)
      if (value !== null) raw.set(key, value)
      return value
    },
    setItem() { throw new Error('LEGACY_STORAGE_READ_ONLY') },
  })
  if (raw.size && !completeLegacy(raw, legacy)) throw new Error('LEGACY_WORKSPACE_UNREADABLE')
  // A local walkthrough can start blank without clearing an existing browser or legacy workspace.
  const blankPreview = typeof window !== 'undefined' && window.location?.hostname === '127.0.0.1'
    && new URLSearchParams(window.location.search).get('start') === 'empty'
  const initial = legacy.origin === 'fallback'
    ? blankPreview ? createWorkspaceData([], []) : createWorkspaceData(demoTasks, demoSources)
    : createWorkspaceData(legacy.tasks, legacy.sources)
  await save(initial)
  if (active()) return initial
}
