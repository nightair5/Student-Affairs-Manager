import { describe, expect, it, vi } from 'vitest'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import type { WorkspaceData } from '../types'
import { withReviewReminders } from './reviewReminders'
import { withReviewDeadlines } from './reviewDeadlines'
import { syncSharedMaterials } from './sharedMaterials'
import { createReviewPersistence } from './reviewPersistence'
import { withMaterialEdits } from './taskEditHistory'
import { snoozeUntilTomorrow, updateTaskWithHistory } from './taskUpdates'
import { createWorkspaceData } from './workspace'

const editedAt = '2026-08-09T08:00:00.000Z'

function render(rows: WorkspaceData) {
  return createWorkspaceData(rows.tasks, rows.sources, rows.drafts, rows.projects, rows.courseBlocks, rows.integrations,
    rows.knowledgeSettings, rows.workPackages, rows.events, rows.migrationLog, rows.recognitionFeedback, rows.legacyData)
}

async function setup() {
  const repository = new CanonicalWorkspaceRepository(new MemoryWorkspaceRecordStore())
  const before = createGoldenWorkspaceV8()
  await repository.save(before)
  const rows = workspaceV8ToLegacyView(before)
  const initialize = vi.fn(async () => { throw new Error('Already initialized') })
  const writer = createReviewPersistence(repository, initialize)
  writer.loaded(rows)
  return { before, rows, writer, repository, initialize }
}

describe('saving review edits without re-projecting unchanged records', () => {
  it('does not write on hydration, re-render or the flush before confirmation', async () => {
    const { rows, before, writer, repository, initialize } = await setup()
    const write = vi.spyOn(repository, 'transaction')
    await writer.save(render(rows), rows)
    await writer.save(render(rows), rows)
    expect(write).not.toHaveBeenCalled()
    expect(initialize).not.toHaveBeenCalled()
    expect(await repository.load()).toEqual(before)
  })
  it('retains the original source version and all prior tasks on archive and restore', async () => {
    const { rows, before, writer, repository } = await setup()
    const archived = { ...rows, sources: rows.sources.map(s => ({ ...s, status: 'archived' as const, updatedAt: editedAt })) }
    await writer.save(render(archived), archived)
    const saved = (await repository.load())!
    expect(saved.sources[0].status).toBe('archived')
    expect(saved.sourceVersions).toEqual(before.sourceVersions)
    expect(saved.tasks).toEqual(before.tasks)
    expect(saved.materials).toEqual(before.materials)
    await writer.save(render(rows), rows)
    expect((await repository.load())!.sources[0].status).toBe(before.sources[0].status)
  })
  it('applies one explicit task change after a failed attempt without changing its materials or reminder', async () => {
    const { rows, before, writer, repository } = await setup()
    const edited = { ...rows, tasks: rows.tasks.map((t, i) => i ? t : updateTaskWithHistory(t, { title: '更新后的标题' }, editedAt)) }
    const write = vi.spyOn(repository, 'transaction').mockRejectedValueOnce(new Error('offline'))
    await expect(writer.save(render(edited), edited)).rejects.toThrow('offline')
    expect(await repository.load()).toEqual(before)
    await writer.save(render(edited), edited)
    await writer.save(render(edited), edited)
    expect(write).toHaveBeenCalledTimes(2)
    const after = (await repository.load())!
    expect(after.tasks[0].title).toBe('更新后的标题')
    expect(after.tasks.slice(1)).toEqual(before.tasks.slice(1))
    expect(after.materials).toEqual(before.materials)
    expect(after.reminderRecords).toEqual(before.reminderRecords)
    expect(after.timePoints).toEqual(before.timePoints)
  })
  it('saves an explicit material edit exactly once and leaves its siblings unchanged', async () => {
    const { rows, before, writer, repository } = await setup()
    const first = rows.tasks[0]
    const target = first.materials[0]
    const materials = first.materials.map(m => m.id === target.id ? { ...m, name: '手动核对的材料名' } : m)
    const edited = { ...rows, tasks: [updateTaskWithHistory(first, { materials }, editedAt), ...rows.tasks.slice(1)] }
    await writer.save(render(edited), edited)
    await writer.save(render(edited), edited)
    const after = (await repository.load())!
    for (const original of before.materials) {
      const current = after.materials.find(m => m.id === original.id)
      if (original.id === target.id) expect(current).toMatchObject({ name: '手动核对的材料名', version: original.version + 1 })
      else expect(current).toEqual(original)
    }
  })
})

describe('shared material edits through the application writer', () => {
  it.each([[0, false], [1, false], [0, true], [1, true]] as const)('owner %i with sibling reflected %s', async (owner, mirror) => {
    const { before, writer, repository } = await setup()
    const original = before.materials[0]
    original.relatedTaskIds.push(before.tasks[1].id)
    before.materials[1].name = original.name
    await repository.save(before)
    const rows = workspaceV8ToLegacyView(before)
    writer.loaded(rows)
    const task = rows.tasks[owner]
    const edited = updateTaskWithHistory(task, {
      materials: task.materials.map(m => m.id === original.id ? { ...m, status: 'verified', done: true } : m),
    }, editedAt)
    const tasks = mirror ? syncSharedMaterials(rows.tasks, task, edited) : rows.tasks.map(t => t === task ? edited : t)
    const next = { ...rows, tasks }
    await writer.save(render(next), next)
    await writer.save(render(next), next)
    const saved = (await repository.load())!
    expect(saved.materials[0]).toEqual({ ...original, status: 'verified', updatedAt: editedAt, version: original.version + 1 })
    expect(saved.materials.slice(1)).toEqual(before.materials.slice(1))
    expect(saved.tasks[1 - owner]).toEqual(before.tasks[1 - owner])
    expect(saved.historyRecords.slice(before.historyRecords.length)).toMatchObject([
      { entityId: original.id, before: 'preparing', after: 'verified', legacyData: { reviewTaskId: task.id } },
    ])
    expect(saved.reminderRecords).toEqual(before.reminderRecords)
    expect(saved.timePoints).toEqual(before.timePoints)
    expect(workspaceV8ToLegacyView(saved).tasks.slice(0, 2).map(t => t.materials[0].status))
      .toEqual(['verified', 'verified'])
  })

  it('rejects concurrent contradictory edits atomically and allows a clean retry', async () => {
    const { before, writer, repository } = await setup()
    const original = before.materials[0]
    original.relatedTaskIds.push(before.tasks[1].id)
    await repository.save(before)
    const rows = workspaceV8ToLegacyView(before)
    writer.loaded(rows)
    const tasks = rows.tasks.map((t, i) => i > 1 ? t : updateTaskWithHistory(t, {
      materials: t.materials.map(m => m.id === original.id ? { ...m, status: i ? 'ready' : 'verified', done: true } : m),
    }, editedAt))
    const conflict = { ...rows, tasks }
    await expect(writer.save(render(conflict), conflict)).rejects.toThrow('TASK_MATERIAL_CONFLICT')
    expect(await repository.load()).toEqual(before)
    const resolved = { ...rows, tasks: syncSharedMaterials(rows.tasks, rows.tasks[0], tasks[0]) }
    await writer.save(render(resolved), resolved)
    expect((await repository.load())!.materials[0].status).toBe('verified')
  })
})

describe('explicit changes after confirmation', () => {
  it('keeps task edits in the same transaction across retry, reload and a repeated save', async () => {
    const { rows, before, writer, repository } = await setup()
    const first = rows.tasks[0]
    const task = updateTaskWithHistory(first, { description: '分两份提交', title: '更新后的任务名' }, editedAt)
    const edited = { ...rows, tasks: [task, ...rows.tasks.slice(1)] }
    vi.spyOn(repository, 'transaction').mockRejectedValueOnce(new Error('offline'))
    await expect(writer.save(render(edited), edited)).rejects.toThrow('offline')
    expect(await repository.load()).toEqual(before)
    await writer.save(render(edited), edited)
    await writer.save(render(edited), edited)
    const saved = (await repository.load())!
    expect(saved.historyRecords.slice(0, before.historyRecords.length)).toEqual(before.historyRecords)
    expect(saved.historyRecords.slice(before.historyRecords.length)).toMatchObject([
      { entityType: 'task', entityId: first.id, fieldName: '任务说明', before: first.description,
        after: '分两份提交', changedAt: editedAt, actor: 'user' },
      { entityId: first.id, fieldName: '任务名称', before: first.title, after: task.title },
    ])
    const restored = workspaceV8ToLegacyView(saved)
    expect(restored.tasks[0].history).toEqual(task.history)
    writer.loaded(restored)
    await writer.save(render(restored), restored)
    expect(await repository.load()).toEqual(saved)
    expect(saved.timePoints).toEqual(before.timePoints)
    expect(saved.sourceVersions).toEqual(before.sourceVersions)
    expect(saved.reminderRecords).toEqual(before.reminderRecords)
  })

  it('retains three changes within the same millisecond including complete and undo', async () => {
    const { rows, writer, repository } = await setup()
    const first = rows.tasks[0]
    const done = updateTaskWithHistory(first, { status: '已完成' }, editedAt)
    const undo = updateTaskWithHistory(done, { status: first.status }, editedAt)
    const again = updateTaskWithHistory(undo, { status: '已完成' }, editedAt)
    const edited = { ...rows, tasks: [again, ...rows.tasks.slice(1)] }
    await writer.save(render(edited), edited)
    const history = workspaceV8ToLegacyView((await repository.load())!).tasks[0].history.slice(first.history.length)
    expect(history.map(item => item.after)).toEqual(['已完成', first.status, '已完成'])
    expect(new Set(history.map(item => item.id)).size).toBe(3)
  })

  it('does not import projected history or overwrite an independent canonical entry', async () => {
    const { rows, writer, repository, before } = await setup()
    const first = rows.tasks[0]
    const foreign = { ...before.historyRecords[0], id: 'preserve-independent', after: '原有记录' }
    await repository.transaction(current => ({ ...current, historyRecords: [...current.historyRecords, foreign] }))
    const task = updateTaskWithHistory(first, { nextAction: '核对页码' }, editedAt)
    const edited = { ...rows, tasks: [{ ...task, history: [...task.history, {
      ...task.history.at(-1)!, id: 'not-an-edit', after: '投影中的记录',
    }] }, ...rows.tasks.slice(1)] }
    const projected = render(edited)
    projected.historyRecords = []
    await writer.save(projected, edited)
    const saved = (await repository.load())!
    expect(saved.historyRecords.slice(0, -1)).toEqual([...before.historyRecords, foreign])
    expect(saved.historyRecords.at(-1)).toMatchObject({ fieldName: '下一步动作', after: '核对页码' })
  })

  it('keeps material transitions attached to their own entity and task without extra task records', async () => {
    const { rows, writer, repository, before } = await setup()
    const first = rows.tasks[0]
    const materials = first.materials.map((m, i) => i ? m : { ...m, status: 'submitted' as const, done: true })
    const task = updateTaskWithHistory(first, { materials }, editedAt)
    const edited = { ...rows, tasks: [task, ...rows.tasks.slice(1)] }
    await writer.save(render(edited), edited)
    const saved = (await repository.load())!
    expect(saved.historyRecords.slice(before.historyRecords.length)).toMatchObject([{
      entityType: 'material', entityId: materials[0].id, after: 'submitted', action: 'material_status_changed',
    }])
    const restored = withMaterialEdits(workspaceV8ToLegacyView(saved).tasks, saved.historyRecords)
    expect(restored[0].history).toEqual(task.history)
    expect(withMaterialEdits(restored, saved.historyRecords)).toEqual(restored)
    expect(restored.slice(1).map(t => t.history)).toEqual(rows.tasks.slice(1).map(t => t.history))
  })

  it('rejects a conflicting ID atomically and accepts an identical retransmission without a duplicate', async () => {
    const { rows, writer, repository, before } = await setup()
    const task = updateTaskWithHistory(rows.tasks[0], { title: '登记新学期材料' }, editedAt)
    const edited = { ...rows, tasks: [task, ...rows.tasks.slice(1)] }
    const conflict = { ...before.historyRecords[0], id: task.history.at(-1)!.id }
    const preserved = { ...before, historyRecords: [...before.historyRecords, conflict] }
    await repository.save(preserved)
    await expect(writer.save(render(edited), edited)).rejects.toThrow('TASK_HISTORY_CONFLICT')
    expect(await repository.load()).toEqual(preserved)
    await repository.save(before)
    await writer.save(render(edited), edited)
    const saved = (await repository.load())!
    writer.loaded(rows)
    await writer.save(render(edited), edited)
    expect((await repository.load())!.historyRecords).toEqual(saved.historyRecords)
  })

  it('preserves the original task ID and ignores copied or fabricated entries when other tasks change', async () => {
    const { rows, writer, repository, before } = await setup()
    const first = updateTaskWithHistory(rows.tasks[0], { title: '一份更正' }, editedAt)
    const second = { ...rows.tasks[1], history: [first.history.at(-1)!, ...rows.tasks[1].history] }
    const edited = { ...rows, tasks: [structuredClone(first), second, ...rows.tasks.slice(2)] }
    await writer.save(render(edited), edited)
    expect((await repository.load())!.historyRecords).toEqual(before.historyRecords)
  })
})

it('reads back an unpinned task and both sides of a snooze after reload', async () => {
  const { rows, writer, repository } = await setup()
  const original = rows.tasks[0]
  async function save(task: typeof original) {
    const current = { ...rows, tasks: [task, ...rows.tasks.slice(1)] }
    await writer.save(render(current), current)
    const restored = workspaceV8ToLegacyView((await repository.load())!)
    writer.loaded(restored)
    return restored.tasks[0]
  }
  const pin = '2027-01-10T00:00:00.000Z'
  const pinned = await save(updateTaskWithHistory(original, { pinnedUntil: pin }))
  expect(pinned.pinnedUntil).toBe(pin)
  const plan = snoozeUntilTomorrow(pinned, new Date('2027-01-03T08:00:00'))
  const later = await save(updateTaskWithHistory(pinned, plan.patch))
  expect(later.pinnedUntil).toBeUndefined()
  expect(later.snoozedUntil).toBe(plan.patch.snoozedUntil)
  const undo = await save(plan.undo(later, '2027-01-03T09:00:00.000Z'))
  expect(undo.snoozedUntil).toBe(pinned.snoozedUntil)
  expect(undo.pinnedUntil).toBe(pin)
  const cleared = await save(updateTaskWithHistory(undo, { pinnedUntil: undefined }))
  expect(cleared.pinnedUntil).toBeUndefined()
  expect(cleared.history.slice(original.history.length)).toHaveLength(6)
})

describe('confirmed task date changes through review persistence', () => {
  it.each(['task-1', 'task-1-sub', 'task-4'])('adds, clears and restores a deadline on %s without changing another owner', async id => {
    const { rows, before, writer, repository } = await setup()
    before.timePoints[0].relatedTaskIds.push('task-1-sub')
    before.materials[0].relatedTaskIds.push('task-1-sub')
    await repository.save(before)
    let current = workspaceV8ToLegacyView(before)
    current.tasks = withReviewDeadlines(current.tasks, before.timePoints)
    const original = current.tasks
    writer.loaded(current)
    for (const [i, deadline] of ['2027-01-30T14:30', '', '2027-02-01', '2027-02-01T10:15'].entries()) {
      const tasks = current.tasks.map(t => t.id !== id ? t : updateTaskWithHistory(t, { deadline }, editedAt))
      const edited = { ...current, tasks }
      await writer.save(render(edited), edited)
      await writer.save(render(edited), edited)
      const saved = (await repository.load())!
      current = workspaceV8ToLegacyView(saved)
      current.tasks = withReviewDeadlines(current.tasks, saved.timePoints)
      const task = current.tasks.find(t => t.id === id)!
      expect(task.deadline).toBe(deadline)
      expect(task.history).toHaveLength(rows.tasks.find(t => t.id === id)!.history.length + i + 1)
      expect(current.tasks.filter(t => t.id !== id).map(t => t.deadline))
        .toEqual(original.filter(t => t.id !== id).map(t => t.deadline))
      expect(saved.materials).toEqual(before.materials)
      expect(saved.timePoints.find(p => p.id === before.timePoints[0].id)).toEqual(before.timePoints[0])
      expect(saved.timePoints.filter(p => p.legacyData?.reviewDeadlineFor === id)).toHaveLength(1)
      expect(saved.reminderRecords).toEqual(before.reminderRecords)
      writer.loaded(current)
    }
  })
})

describe('reminder edits and history persist together', () => {
  it.each(['email', 'browser'] as const)('saves one editable %s plan without modifying previous deliveries', async channel => {
    const { writer, before, repository } = await setup()
    const old = before.reminderRecords[0]
    const taskId = old.taskId
    before.reminderRecords.push({ ...old, id: 'delivered', channel, status: 'sent', sentAt: editedAt })
    await repository.save(before)
    let rows = workspaceV8ToLegacyView(before)
    rows.tasks = withReviewReminders(rows.tasks, before.reminderRecords)
    writer.loaded(rows)
    for (const [i, enabled] of [true, false, true].entries()) {
      const plan = { id: 'local-plan', channel, enabled, scheduledAt: '2027-01-30T14:30' }
      const edited = { ...rows, tasks: rows.tasks.map(task => task.id === taskId
        ? updateTaskWithHistory(task, { reminders: [...task.reminders.filter(r => r.id !== plan.id), plan] }, editedAt)
        : task) }
      await writer.save(render(edited), edited)
      await writer.save(render(edited), edited)
      const saved = (await repository.load())!
      expect(saved.historyRecords.length).toBe(before.historyRecords.length + i + 1)
      expect(saved.reminderRecords.slice(0, -1)).toEqual(before.reminderRecords)
      expect(saved.reminderRecords.at(-1)).toMatchObject({
        id: plan.id, taskId, channel, status: enabled && channel === 'browser' ? 'scheduled' : 'draft', sentAt: null,
      })
      rows = workspaceV8ToLegacyView(saved)
      rows.tasks = withReviewReminders(rows.tasks, saved.reminderRecords)
      const reminders = rows.tasks.find(t => t.id === taskId)!.reminders
      expect(reminders.filter(r => r.id === plan.id)).toEqual([plan])
      expect(reminders.some(r => r.id === 'delivered')).toBe(false)
      writer.loaded(rows)
    }
  })
})
