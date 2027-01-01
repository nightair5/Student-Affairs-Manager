import type { CanonicalWorkspaceRepository } from './repository'
import type { WorkspaceV8 } from './types'

const removalField = 'calendar.removed'

// Retain the event in the canonical graph, including its accepted suggestion,
// time points and evidence. Only agenda views filter these IDs. Replay in
// append order so that clock changes cannot bring a deleted event back.
export function removedEventIds(workspace: WorkspaceV8): Set<string> {
  const removed = new Set<string>()
  for (const row of workspace.historyRecords) {
    if (row.entityType !== 'event' || row.actor !== 'user' || row.fieldName !== removalField) continue
    if (row.action === 'removed' && row.before === false && row.after === true) removed.add(row.entityId)
    if (row.action === 'restored' && row.before === true && row.after === false) removed.delete(row.entityId)
  }
  return removed
}

export function setEventRemoved(
  repository: CanonicalWorkspaceRepository, eventId: string, removed: boolean, expectedUpdatedAt?: string,
): Promise<WorkspaceV8> {
  return repository.transaction(current => {
    const event = current.events.find(row => row.id === eventId)
    if (!event || (expectedUpdatedAt !== undefined && event.updatedAt !== expectedUpdatedAt)) {
      throw new Error('EVENT_CHANGED')
    }
    if (removedEventIds(current).has(eventId) === removed) return current

    const origin = current.historyRecords.find(row =>
      row.entityType === 'event' && row.entityId === eventId && row.action === 'created')
    const now = new Date(Math.max(Date.now(), Date.parse(event.updatedAt) + 1)).toISOString()
    return {
      ...current, savedAt: now,
      events: current.events.map(row => row === event ? { ...row, updatedAt: now } : row),
      historyRecords: [...current.historyRecords, {
        id: 'history:' + crypto.randomUUID(), entityType: 'event', entityId: eventId,
        action: removed ? 'removed' : 'restored', fieldName: removalField,
        before: !removed, after: removed, actor: 'user', changedAt: now,
        sourceVersionId: origin?.sourceVersionId ?? null,
        reason: removed ? '从日程中删除单项活动' : '恢复已删除的活动',
      }],
    }
  })
}
