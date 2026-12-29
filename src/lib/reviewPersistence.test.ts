import { describe, expect, it, vi } from 'vitest'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import type { WorkspaceData } from '../types'
import { createReviewPersistence } from './reviewPersistence'
import { updateTaskWithHistory } from './taskUpdates'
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
