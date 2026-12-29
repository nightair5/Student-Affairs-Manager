import { assert, describe, it } from 'vitest'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import type { WorkspaceV8 } from '../domain/v2/types'
import { updatedTimePoints, withReviewDeadlines } from './reviewDeadlines'
import { updateTaskWithHistory } from './taskUpdates'

const now = '2026-08-09T08:00:00.000Z'

function rows(data: WorkspaceV8) {
  return withReviewDeadlines(workspaceV8ToLegacyView(data).tasks, data.timePoints)
}

function proposed(data: WorkspaceV8, id: string, value: string) {
  const prior = rows(data)
  return [prior, prior.map(t => t.id === id ? updateTaskWithHistory(t, { deadline: value }, now) : t)]
}

async function edit(data: WorkspaceV8, id: string, value: string) {
  const repo = new CanonicalWorkspaceRepository(new MemoryWorkspaceRecordStore())
  await repo.save(data)
  const [before, after] = proposed(data, id, value)
  await repo.transaction(w => ({ ...w, timePoints: updatedTimePoints(w, before, after) }))
  const saved = (await repo.load())!
  assert.equal(rows(saved).find(t => t.id === id)?.deadline, value)
  assert.deepEqual(saved.materials, data.materials)
  assert.deepEqual(saved.events, data.events)
  assert.deepEqual(saved.evidenceRefs, data.evidenceRefs)
  assert.deepEqual(saved.reminderRecords, data.reminderRecords)
  assert.deepEqual(updatedTimePoints(saved, before, after), saved.timePoints)
  return saved
}

describe('editing a confirmed task deadline', () => {
  it('updates one private deadline without rewriting the quoted text or a separate planned start', async () => {
    const data = createGoldenWorkspaceV8()
    const old = data.timePoints[1]
    old.legacyData = { evidenceIds: ['evidence-1'], other: '保留' }
    data.timePoints.unshift({ ...old, id: 'plan', type: 'planned_start' })
    const saved = await edit(data, 'task-2', '2026-08-22T13:30')
    assert.deepEqual(saved.timePoints.filter(p => p.id !== old.id), data.timePoints.filter(p => p.id !== old.id))
    const point = saved.timePoints.find(p => p.id === old.id)!
    assert.equal(point.rawText, old.rawText)
    assert.equal(point.legacyData?.other, '保留')
    assert.deepEqual(point.legacyData?.evidenceIds, ['evidence-1'])
    assert.equal(point.normalizedValue, '2026-08-22T13:30')
    assert.equal(point.precision, 'exact')
    assert.equal(point.isAllDay, false)
    assert.equal(point.timezone, data.settings.defaultTimezone)
    assert.equal(point.needsConfirmation, false)
    const cleared = await edit(saved, 'task-2', '')
    assert.equal(cleared.timePoints.find(p => p.id === old.id)?.normalizedValue, null)
    const restored = await edit(cleared, 'task-2', '2026-08-23')
    assert.deepEqual(restored.timePoints.filter(p => p.id === old.id)
      .map(p => [p.rawText, p.normalizedValue, p.isAllDay, p.timezone]), [[old.rawText, '2026-08-23', true, null]])
  })

  for (const id of ['task-1', 'task-1-sub']) it('isolates a shared deadline when editing ' + id, async () => {
    const data = createGoldenWorkspaceV8()
    data.timePoints[0].relatedTaskIds.push('task-1-sub')
    data.materials[0].relatedTaskIds.push('task-1-sub')
    const other = id === 'task-1' ? 'task-1-sub' : 'task-1'
    const changed = await edit(data, id, '2026-08-14')
    const cleared = await edit(changed, id, '')
    const replaced = await edit(cleared, id, '2026-08-16T18:00')
    for (const saved of [changed, cleared, replaced]) {
      assert.equal(saved.timePoints.length, data.timePoints.length + 1)
      assert.deepEqual(saved.timePoints.filter(p => data.timePoints.some(old => old.id === p.id)), data.timePoints)
      assert.equal(rows(saved).find(t => t.id === other)?.deadline, '2026-08-10T18:00')
      assert.equal(workspaceV8ToLegacyView(saved).materialItems[0].deadline, '2026-08-10T18:00')
    }
  })

  it('protects links from both a material and a deadline even when only one side lists the other', async () => {
    const data = createGoldenWorkspaceV8()
    data.materials[2].deadlineTimePointId = null
    const a = await edit(data, 'task-1', '')
    const b = await edit(a, 'task-3', '2026-08-29T13:00')
    assert.deepEqual(b.timePoints.filter(p => data.timePoints.some(old => old.id === p.id)), data.timePoints)
    assert.equal(b.timePoints.length, data.timePoints.length + 2)
  })

  it('keeps old deadlines independently and never revives one after an explicit clear', async () => {
    const data = createGoldenWorkspaceV8()
    data.timePoints.push({ ...data.timePoints[1], id: 'also', type: 'submission_deadline', normalizedValue: '2026-08-22' })
    const cleared = await edit(data, 'task-2', '')
    const edited = await edit(cleared, 'task-2', '2026-09-10')
    const again = await edit(edited, 'task-2', '')
    assert.equal(again.timePoints.length, data.timePoints.length + 1)
    assert.deepEqual(again.timePoints.filter(p => p.taskId !== 'task-2' || p.normalizedValue), data.timePoints)
    assert.equal(rows(again).find(t => t.id === 'task-2')?.deadline, '')
  })

  it('adds a missing date once without reusing the planned start or a result announcement', async () => {
    const data = createGoldenWorkspaceV8()
    data.timePoints.push({ ...data.timePoints[3], id: 'review-deadline-task-4', type: 'result_announcement',
      normalizedValue: '2026-08-25T18:00', timezone: 'Asia/Shanghai', needsConfirmation: false, precision: 'exact' })
    assert.equal(rows(data).find(t => t.id === 'task-4')?.deadline, '')
    const added = await edit(data, 'task-4', '2026-08-26T14:30')
    const cleared = await edit(added, 'task-4', '')
    assert.equal(cleared.timePoints.length, data.timePoints.length + 1)
    assert.deepEqual(cleared.timePoints.filter(p => p.type !== 'task_deadline' || p.taskId !== 'task-4'), data.timePoints)
    const missing = await edit(cleared, 'task-1-sub', '2026-08-17')
    assert.equal(missing.timePoints.length, data.timePoints.length + 2)
  })

  it('keeps an unresolved original as evidence when its sole deadline is supplied', async () => {
    const data = createGoldenWorkspaceV8()
    const old = data.timePoints[3]
    old.type = 'submission_deadline'
    old.rawText = '提交时间待定'
    const saved = await edit(data, 'task-4', '2026-09-10')
    assert.equal(saved.timePoints.length, data.timePoints.length)
    const point = saved.timePoints.find(p => p.id === old.id)!
    assert.equal(point.rawText, '提交时间待定')
    assert.equal(point.precision, 'date_only')
    assert.equal(point.needsConfirmation, false)
  })

  it('writes separate dates in one save for the two owners of a shared time', async () => {
    const data = createGoldenWorkspaceV8()
    data.timePoints[0].relatedTaskIds.push('task-1-sub')
    const before = rows(data)
    const next = before.map((t, i) => i > 1 ? t : updateTaskWithHistory(t, { deadline: '2026-08-1' + (i + 2) }, now))
    const repo = new CanonicalWorkspaceRepository(new MemoryWorkspaceRecordStore())
    await repo.save(data)
    await repo.transaction(w => ({ ...w, timePoints: updatedTimePoints(w, before, next) }))
    const saved = (await repo.load())!
    assert.deepEqual(rows(saved).slice(0, 2).map(t => t.deadline), ['2026-08-12', '2026-08-13'])
    assert.equal(saved.timePoints.length, data.timePoints.length + 2)
    assert.deepEqual(saved.timePoints.find(p => p.id === 'time-1'), data.timePoints[0])
    assert.deepEqual(updatedTimePoints(saved, before, next), saved.timePoints)
  })

  it('does not convert a stale task view or a title edit into a change to the current date', () => {
    const data = createGoldenWorkspaceV8()
    const prior = rows(data)
    const next = prior.map(t => updateTaskWithHistory(t, { title: t.title + '（更新）' }, now))
    data.timePoints[1].normalizedValue = '2026-08-24'
    const before = structuredClone(data)
    assert.deepEqual(updatedTimePoints(data, prior, next), before.timePoints)
    assert.deepEqual(data, before)
  })
})

it('refuses to overwrite a newer deadline or a deleted owner with an old form', () => {
  const data = createGoldenWorkspaceV8()
  const [before, after] = proposed(data, 'task-2', '2027-02-01')
  data.timePoints[1].normalizedValue = '2027-03-19'
  assert.throws(() => updatedTimePoints(data, before, after), /TASK_DEADLINE_CONFLICT/u)
  data.tasks = data.tasks.filter(t => t.id !== 'task-2')
  assert.throws(() => updatedTimePoints(data, before, after), /TASK_DEADLINE_OWNER_MISSING/u)
})

it('rejects invalid date changes without replacing the original', () => {
  const data = createGoldenWorkspaceV8()
  const snapshot = structuredClone(data)
  for (const value of ['2027-02-29', '2027-04-15T25:30', '未定']) {
    const [before, after] = proposed(data, 'task-2', value)
    assert.throws(() => updatedTimePoints(data, before, after), /TASK_DEADLINE_INVALID/u)
  }
  assert.deepEqual(data, snapshot)
})
