import { describe, expect, it } from 'vitest'
import { removedEventIds, setEventRemoved } from './directEventRemoval'
import { createGoldenWorkspaceV8 } from './fixtures'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from './repository'
import { validateWorkspaceV8 } from './validators/workspaceValidator'

async function setup() {
  const repository = new CanonicalWorkspaceRepository(new MemoryWorkspaceRecordStore())
  const original = createGoldenWorkspaceV8()
  await repository.save(original)
  return { repository, original, event: original.events[0] }
}

describe('single event removal', () => {
  it('survives backup and reload, preserves linked facts and restores the latest event without overwriting edits', async () => {
    const { repository, original, event } = await setup()
    const hidden = await setEventRemoved(repository, event.id, true, event.updatedAt)
    expect(removedEventIds(hidden)).toEqual(new Set([event.id]))
    expect(hidden.events[0]).toEqual({ ...event, updatedAt: hidden.savedAt })
    expect(hidden.historyRecords.slice(0, -1)).toEqual(original.historyRecords)
    expect(hidden.historyRecords.at(-1)).toMatchObject({
      entityId: event.id, entityType: 'event', actor: 'user', action: 'removed', before: false, after: true,
    })
    for (const key of ['tasks', 'materials', 'projects', 'timePoints', 'evidenceRefs', 'reminderRecords', 'sourceVersions'] as const) {
      expect(hidden[key]).toEqual(original[key])
    }
    expect(await setEventRemoved(repository, event.id, true)).toEqual(hidden)
    const reopened = (await setup()).repository
    await reopened.save(reopened.importJson(repository.exportJson(hidden)))
    expect(removedEventIds((await reopened.load())!)).toEqual(new Set([event.id]))
    const edited = await reopened.transaction(current => {
      current.tasks[0].title = '补交报名表'
      current.events[0].location = '新会议室'
      return current
    })
    const restored = await setEventRemoved(reopened, event.id, false)
    expect(validateWorkspaceV8(restored).valid).toBe(true)
    expect(removedEventIds(restored).size).toBe(0)
    expect(restored.tasks).toEqual(edited.tasks)
    expect(restored.events[0]).toEqual({ ...edited.events[0], updatedAt: restored.savedAt })
    expect(restored.historyRecords.slice(-2).map(row => row.action)).toEqual(['removed', 'restored'])
    expect(await setEventRemoved(reopened, event.id, false)).toEqual(restored)
  })

  it('refuses unknown events and stale operations without changing the workspace', async () => {
    const { repository, event } = await setup()
    const hidden = await setEventRemoved(repository, event.id, true, event.updatedAt)
    await expect(setEventRemoved(repository, 'missing', true)).rejects.toThrow('EVENT_CHANGED')
    await expect(setEventRemoved(repository, event.id, false, event.updatedAt)).rejects.toThrow('EVENT_CHANGED')
    expect(await repository.load()).toEqual(hidden)
  })

  it('uses only explicit user decisions in append order even when clocks disagree', async () => {
    const { repository, event } = await setup()
    await setEventRemoved(repository, event.id, true)
    const restored = await setEventRemoved(repository, event.id, false)
    const [remove, restore] = restored.historyRecords.slice(-2)
    restore.changedAt = event.createdAt
    restored.historyRecords.push(
      { ...remove, id: 'system-edit', actor: 'system' },
      { ...remove, id: 'other-field', fieldName: 'title' },
      { ...remove, id: 'invalid-decision', after: 'true' },
    )
    expect(removedEventIds(restored).size).toBe(0)
  })
})
