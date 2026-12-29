import type { HistoryRecord, WorkspaceV8 } from '../domain/v2/types'
import type { HistoryEntry, Task } from '../types'

// Only an explicit edit can issue a record. The key stays in the live React
// state until the queued write succeeds. A projection, import or JSON copy
// cannot create a new command by replaying a task's displayed history.
const edits = new WeakMap<HistoryEntry, { taskId: string; record: HistoryRecord }>()

export function registerTaskEdits(task: Task, changes: HistoryEntry[]) {
  const used = new Set(task.history.map(entry => entry.id))
  for (const change of changes) {
    const base = change.id
    let suffix = 1
    while (used.has(change.id)) change.id = base + '-' + suffix++
    used.add(change.id)
    const material = change.entityType === 'material'
    const record: HistoryRecord = {
      id: change.id, entityType: material ? 'material' : 'task', entityId: change.entityId ?? task.id,
      fieldName: change.field, before: change.before, after: change.after, changedAt: change.changedAt,
      action: change.action ?? 'updated', actor: 'user', reason: null, sourceVersionId: null,
      ...(material && { legacyData: { reviewTaskId: task.id } }),
    }
    edits.set(change, { taskId: task.id, record })
  }
}

export function appendTaskEdits(current: WorkspaceV8, previous: Task[], next: Task[]) {
  const prior = new Map(previous.map(t => [t.id, t]))
  const additions: HistoryRecord[] = []
  const records = new Map(current.historyRecords.map(h => [h.id, h]))
  for (const task of next) {
    const before = prior.get(task.id)
    if (!before || before.history === task.history) continue
    const saved = new Set(before.history)
    for (const entry of task.history) {
      if (saved.has(entry)) continue
      const edit = edits.get(entry)
      if (!edit || edit.taskId !== task.id) continue
      const { record } = edit
      const existing = records.get(record.id)
      if (existing) {
        if (existing.entityId !== record.entityId || existing.entityType !== record.entityType
          || existing.action !== record.action || existing.fieldName !== record.fieldName
          || existing.actor !== record.actor || existing.changedAt !== record.changedAt
          || existing.before !== record.before || existing.after !== record.after) throw new Error('TASK_HISTORY_CONFLICT')
        continue
      }
      if (!current.tasks.some(t => t.id === task.id) || record.entityType === 'material'
        && !current.materials.some(m => m.id === record.entityId && m.relatedTaskIds.includes(task.id))) {
        throw new Error('TASK_HISTORY_OWNER_MISSING')
      }
      records.set(record.id, record)
      additions.push(record)
    }
  }
  return additions.length ? [...current.historyRecords, ...additions] : current.historyRecords
}

// The v8 task view already contains task records. Restore only material edits
// made from that task, once, in the same order as the canonical log.
export function withMaterialEdits(tasks: Task[], history: HistoryRecord[] = []) {
  const order = new Map(history.map((h, i) => [h.id, i]))
  const byTask = new Map<string, HistoryEntry[]>()
  for (const record of history) {
    const owner = record.legacyData?.reviewTaskId
    if (typeof owner !== 'string' || record.entityType !== 'material' || record.action !== 'material_status_changed'
      || record.actor !== 'user' || typeof record.before !== 'string' || typeof record.after !== 'string') continue
    const entries = byTask.get(owner) ?? []
    entries.push({
      id: record.id, field: record.fieldName ?? '材料状态', actor: record.actor, changedAt: record.changedAt,
      before: record.before, after: record.after, action: record.action, entityType: 'material', entityId: record.entityId,
    })
    byTask.set(owner, entries)
  }
  return tasks.map(task => {
    const extra = byTask.get(task.id)?.filter(h => task.materials.some(m => m.id === h.entityId)
      && !task.history.some(old => old.id === h.id))
    if (!extra?.length) return task
    const entries = [...task.history, ...extra].sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity))
    return { ...task, history: entries }
  })
}
