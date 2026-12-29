import { describe, expect, it } from 'vitest'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import type { Material, Task } from '../types'
import { appendTaskEdits } from './taskEditHistory'
import { updateTaskWithHistory } from './taskUpdates'
import { isMaterialMirror, syncSharedMaterials, updatedMaterials } from './sharedMaterials'

const now = '2026-08-09T08:00:00.000Z'

function setup() {
  const workspace = createGoldenWorkspaceV8()
  const original = workspace.materials[0]
  original.relatedTaskIds.push(workspace.tasks[1].id)
  Object.assign(original, {
    name: '匿名审核表', quantity: 2, required: false, submissionChannel: '学院系统',
    formatRequirements: ['PDF'], namingRequirements: ['编号'], legacyData: { ...original.legacyData, extra: '保留' },
  })
  workspace.materials[1].name = original.name
  const { tasks } = workspaceV8ToLegacyView(workspace)
  function change(task: Task, fields: Partial<Material>, at = now) {
    return updateTaskWithHistory(task, {
      materials: task.materials.map(m => m.id === original.id ? { ...m, ...fields } : m),
    }, at)
  }
  return { workspace, original, tasks, change }
}

describe('共享材料保存只采纳逐项的用户变更', () => {
  it.each([0, 1])('任一任务的修改均不被另一行旧值覆盖，重试不重复增版 %d', index => {
    const { workspace, original, tasks, change } = setup()
    const before = structuredClone(workspace)
    const next = tasks.map((t, i) => i === index ? change(t, { status: 'verified', done: true }) : t)
    const materials = updatedMaterials(workspace, tasks, next)
    expect(materials[0]).toEqual({ ...original, status: 'verified', updatedAt: now, version: original.version + 1 })
    expect(materials.slice(1)).toEqual(workspace.materials.slice(1))
    expect(updatedMaterials({ ...workspace, materials }, tasks, next)).toEqual(materials)
    expect(workspace).toEqual(before)
  })

  it('同步显示保留各自的归属和同名异件，读回只有一份材料和一条状态历史', async () => {
    const { workspace, original, tasks, change } = setup()
    const edited = change(tasks[0], { status: 'verified', done: true })
    const next = syncSharedMaterials(tasks, tasks[0], edited)
    expect(next[0]).toBe(edited)
    expect(next[0].materials[1]).toBe(tasks[0].materials[1])
    expect(next[1].materials[0]).toEqual({ ...tasks[1].materials[0], status: 'verified', done: true })
    expect(next[1].updatedAt).toBe(tasks[1].updatedAt)
    expect(next[1].history).toBe(tasks[1].history)
    expect(isMaterialMirror(tasks[1], next[1])).toBe(true)
    expect(isMaterialMirror(tasks[0], next[0])).toBe(false)
    expect(next[2]).toBe(tasks[2])
    const store = new MemoryWorkspaceRecordStore()
    const repository = new CanonicalWorkspaceRepository(store)
    await repository.save(workspace)
    for (let i = 0; i < 2; i++) await repository.transaction(current => ({
      ...current, materials: updatedMaterials(current, tasks, next), historyRecords: appendTaskEdits(current, tasks, next),
    }))
    const saved = (await new CanonicalWorkspaceRepository(store).load())!
    expect(saved.materials.filter(m => m.id === original.id)).toEqual([
      { ...original, status: 'verified', updatedAt: now, version: original.version + 1 },
    ])
    expect(saved.historyRecords.slice(workspace.historyRecords.length)).toMatchObject([
      { entityType: 'material', entityId: original.id, action: 'material_status_changed', after: 'verified' },
    ])
    const restored = workspaceV8ToLegacyView(saved)
    expect(restored.tasks.slice(0, 2).map(t => t.materials[0].status)).toEqual(['verified', 'verified'])
  })

  it('改名和改状态可合并，保存一次只增一版，保留其他任务同一批次的修改', () => {
    const { workspace, original, tasks, change } = setup()
    const renamed = change(tasks[0], { name: '审核表正本' })
    const first = syncSharedMaterials(tasks, tasks[0], renamed)
    const later = '2026-08-09T08:00:03.000Z'
    const status = change(first[1], { status: 'submitted', done: true }, later)
    const next = syncSharedMaterials(first, first[1], status)
    expect(isMaterialMirror(tasks[0], next[0])).toBe(false)
    expect(next[0].materials[0]).toMatchObject({ name: '审核表正本', done: true, status: 'submitted' })
    expect(updatedMaterials(workspace, tasks, next)[0]).toEqual({
      ...original, name: '审核表正本', status: 'submitted', updatedAt: later, version: original.version + 1,
    })
  })

  it('只改名称时不覆盖已保存的新状态，也不从其他字段重建材料', () => {
    const { workspace, original, tasks, change } = setup()
    const next = [change(tasks[0], { name: '更正材料名' }), ...tasks.slice(1)]
    original.status = 'submitted'
    expect(updatedMaterials(workspace, tasks, next)[0]).toEqual({
      ...original, name: '更正材料名', updatedAt: now, version: original.version + 1,
    })
    expect(updatedMaterials(workspace, tasks, structuredClone(tasks))).toBe(workspace.materials)
    const title = updateTaskWithHistory(tasks[0], { title: '新标题' }, now)
    const rows = syncSharedMaterials(tasks, tasks[0], title)
    expect(rows[1]).toBe(tasks[1])
    expect(updatedMaterials(workspace, tasks, rows)).toBe(workspace.materials)
  })

  it('单次保存仅反映当前状态，并支持回到未完成和旧版仅 done 标记的材料', () => {
    const { workspace, original, tasks, change } = setup()
    const ready = syncSharedMaterials(tasks, tasks[0], change(tasks[0], { status: 'ready', done: true }))
    const saved = { ...workspace, materials: updatedMaterials(workspace, tasks, ready) }
    const reset = syncSharedMaterials(ready, ready[1], change(ready[1], { status: 'preparing', done: false }))
    expect(reset[0].materials[0]).toMatchObject({ status: 'preparing', done: false })
    expect(updatedMaterials(saved, ready, reset)[0]).toMatchObject({ status: 'preparing', version: original.version + 2 })
    expect(updatedMaterials(workspace, tasks, reset)[0]).toBe(original)
    original.status = 'missing'
    const legacy = tasks.map(t => ({ ...t, materials: t.materials.map(m => ({ ...m, status: undefined })) }))
    const completed = syncSharedMaterials(legacy, legacy[0], change(legacy[0], { done: true }))
    expect(updatedMaterials(workspace, legacy, completed)[0]).toMatchObject({ status: 'ready', version: original.version + 1 })
  })

  it('旧值与当前状态不符、两行决定相反或已失去关联时拒绝覆盖', () => {
    const { workspace, original, tasks, change } = setup()
    const ready = change(tasks[0], { status: 'ready', done: true })
    const verified = change(tasks[1], { status: 'verified', done: true })
    expect(() => updatedMaterials(workspace, tasks, [ready, verified])).toThrow('TASK_MATERIAL_CONFLICT')
    original.status = 'submitted'
    expect(() => updatedMaterials(workspace, tasks, [ready])).toThrow('TASK_MATERIAL_CONFLICT')
    original.relatedTaskIds = [tasks[1].id]
    expect(() => updatedMaterials(workspace, tasks, [ready])).toThrow('TASK_MATERIAL_OWNER_MISSING')
  })
})
