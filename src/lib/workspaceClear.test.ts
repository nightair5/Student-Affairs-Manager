import { describe, expect, it, vi } from 'vitest'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import { openWorkspace } from './openWorkspace'
import { IndexedDbWorkspaceRepository } from './repository'
import { createReviewPersistence } from './reviewPersistence'
import { clearWorkspace, createClearConfirmation } from './workspaceClear'

const backup = { saved: '保留迁移备份' }

function setup() {
  const previous = createGoldenWorkspaceV8()
  const store = new MemoryWorkspaceRecordStore({ current: previous, 'backup:old': backup })
  const canonical = new CanonicalWorkspaceRepository(store)
  const repository = new IndexedDbWorkspaceRepository(canonical)
  const read = async () => {
    const actual = await canonical.load()
    return actual && workspaceV8ToLegacyView(actual)
  }
  return { previous, store, repository, read, canonical }
}

describe('清空当前工作区后不会重新导入历史任务', () => {
  it('先后两次启动均不触及旧存储，只有一次替换写入，不删除迁移备份', async () => {
    const { repository, store, canonical, read } = setup()
    const old = vi.fn(() => { throw new Error('unexpected legacy access') })
    const save = vi.fn()
    const remove = vi.spyOn(store, 'remove')
    const put = vi.spyOn(store, 'write')
    const transaction = vi.spyOn(store, 'transaction')
    const blank = await clearWorkspace(repository)
    const writer = createReviewPersistence(canonical, save)
    writer.loaded(blank)
    await writer.save(blank, blank)
    expect(put).toHaveBeenCalledOnce()
    expect(put.mock.calls[0][0]).toBe('current')
    expect(transaction).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    for (let n = 0; n < 2; n++) {
      const loaded = await openWorkspace(read, save, () => true, old)
      expect(loaded).toMatchObject({ tasks: [], drafts: [], sources: [], projects: [], events: [], courseBlocks: [] })
    }
    expect(await canonical.load()).toMatchObject({
      schemaVersion: 8, tasks: [], extractionDrafts: [], sources: [], sourceVersions: [], projects: [], milestones: [],
      workPackages: [], events: [], materials: [], historyRecords: [], reminderRecords: [], timePoints: [], evidenceRefs: [],
    })
    expect(await store.read('backup:old')).toEqual(backup)
    expect(old).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it('写入失败时旧工作区完整保留，重试可用', async () => {
    const { repository, store, previous, canonical } = setup()
    vi.spyOn(store, 'write').mockRejectedValueOnce(new Error('disk full'))
    await expect(clearWorkspace(repository)).rejects.toThrow('disk full')
    expect(await canonical.load()).toEqual(previous)
    expect(await store.read('backup:old')).toEqual(backup)
    await expect(clearWorkspace(repository)).resolves.toMatchObject({ tasks: [] })
  })

  it('点击一次和取消都不执行清空，确认期间不接受双击或取消，失败后可重新确认', async () => {
    const notify = vi.fn()
    const render = vi.fn()
    const guard = createClearConfirmation(render, notify)
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const clear = vi.fn(async () => { await wait })
    guard.open()
    const stale = render.mock.calls.at(-1)![0]
    guard.cancel()
    guard.open()
    await guard.confirm(stale, clear)
    expect(clear).not.toHaveBeenCalled()
    const selected = render.mock.calls.at(-1)![0]
    const pending = guard.confirm(selected, clear)
    guard.cancel()
    await guard.confirm(selected, clear)
    expect(clear).toHaveBeenCalledOnce()
    expect(render).toHaveBeenLastCalledWith({ busy: true, file: null })
    expect(notify).not.toHaveBeenCalledWith(expect.stringContaining('已清空'))
    release()
    await pending
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('已清空'))
    guard.open()
    await guard.confirm(render.mock.calls.at(-1)![0], async () => { throw new Error('unavailable') })
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('清空失败'))
    guard.open()
    expect(render).toHaveBeenLastCalledWith({ busy: false, file: null })
  })
})
