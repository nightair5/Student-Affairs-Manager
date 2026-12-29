import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import { IndexedDbWorkspaceRepository, MAX_WORKSPACE_IMPORT_BYTES } from '../lib/repository'
import { createWorkspaceImport, type PendingImport } from '../lib/workspaceImport'
import { WorkspaceConfirmation } from './WorkspaceControls'

function setup() {
  const view = { selection: null as PendingImport | null, message: '' }
  const importer = createWorkspaceImport(value => { view.selection = value }, message => { view.message = message })
  return { importer, view }
}

describe('导入本机工作区之前确认替换', () => {
  it('选择、取消、重选同一个文件均不读取或写入，只有最新确认能替换', async () => {
    const current = createGoldenWorkspaceV8()
    const replacement = structuredClone(current)
    replacement.workspace.title = '匿名恢复工作区'
    const store = new MemoryWorkspaceRecordStore()
    const canonical = new CanonicalWorkspaceRepository(store)
    await canonical.save(current)
    const repository = new IndexedDbWorkspaceRepository(canonical)
    const { importer, view } = setup()
    let reads = 0
    let imports = 0
    const file = { name: '恢复.json', size: 1024, text: async () => { reads++; return canonical.exportJson(replacement) } }
    const replace = async (json: string) => { imports++; await repository.importAndReplace(json) }
    importer.select(file)
    const stale = view.selection!
    expect(stale.file.name).toBe('恢复.json')
    importer.cancel()
    expect(view.selection).toBeNull()
    importer.select(file)
    await importer.confirm(stale, replace)
    expect([reads, imports]).toEqual([0, 0])
    expect(await canonical.load()).toEqual(current)
    const pending = view.selection!
    const first = importer.confirm(pending, replace)
    importer.cancel()
    importer.select({ ...file, name: '另一个文件.json' })
    expect(view.selection).toMatchObject({ busy: true, file: { name: file.name } })
    await Promise.all([first, importer.confirm(pending, replace)])
    expect([reads, imports]).toEqual([1, 1])
    expect(view.selection).toBeNull()
    expect(view.message).toContain('已替换')
    expect(await new CanonicalWorkspaceRepository(store).load()).toEqual(replacement)
  })

  it('超限不读取，文件不可读和校验失败后释放锁并保留原工作区', async () => {
    const original = createGoldenWorkspaceV8()
    const canonical = new CanonicalWorkspaceRepository(new MemoryWorkspaceRecordStore())
    await canonical.save(original)
    const repository = new IndexedDbWorkspaceRepository(canonical)
    const { importer, view } = setup()
    let reads = 0
    const broken = { name: '错误.json', size: 10, text: async () => { reads++; return '{' } }
    const replace = async (json: string) => { await repository.importAndReplace(json) }
    importer.select({ ...broken, size: MAX_WORKSPACE_IMPORT_BYTES + 1 })
    expect(view.selection).toBeNull()
    expect(view.message).toContain('5 MB')
    expect(reads).toBe(0)
    importer.select({ ...broken, text: async () => { throw new Error('unreadable') } })
    await importer.confirm(view.selection!, replace)
    expect(view.message).toContain('无法读取')
    importer.select(broken)
    await importer.confirm(view.selection!, replace)
    expect(view.message).toContain('未能确认')
    expect(view.selection).toBeNull()
    expect(reads).toBe(1)
    expect(await canonical.load()).toEqual(original)
    importer.select({ ...broken, text: async () => canonical.exportJson(original) })
    await importer.confirm(view.selection!, replace)
    expect(view.message).toContain('已替换')
  })

  it('不能在已写入但刷新失败时承诺原数据未变', async () => {
    const { importer, view } = setup()
    importer.select({ name: '备份.json', size: 2, text: async () => '{}' })
    await importer.confirm(view.selection!, async () => { throw new Error('readback unavailable') })
    expect(view.message).toContain('刷新核对')
    expect(view.message).not.toContain('未更改')
    expect(view.selection).toBeNull()
  })

  it('清空要求独立确认并说明保留迁移备份', () => {
    const render = (busy: boolean) => renderToStaticMarkup(createElement(WorkspaceConfirmation, {
      counts: { projects: 1, tasks: 4, events: 0 }, selection: { file: null, busy },
      onCancel: () => undefined, onConfirm: () => undefined,
    }))
    expect(render(false)).toContain('清空本机工作区？')
    expect(render(false)).toContain('迁移备份仍然保留')
    expect(render(false)).toContain('确认清空')
    expect(render(false)).not.toContain('替换并导入')
    expect(render(true)).toContain('正在清空')
    expect(render(true)).not.toContain('<button')
  })

  it('文件名按纯文本显示，确认前先提供取消，导入期间不重复展示操作', () => {
    const file = { name: '<img src=x>.json', size: 1, text: async () => '' }
    const render = (busy: boolean) => renderToStaticMarkup(createElement(WorkspaceConfirmation, {
      counts: { projects: 2, tasks: 5, events: 3 }, selection: { file, busy },
      onCancel: () => undefined, onConfirm: () => undefined,
    }))
    const html = render(false)
    expect(html).toContain('role="dialog"')
    expect(html).toContain('&lt;img src=x&gt;.json')
    expect(html).not.toContain('<img')
    expect(html).toContain('2 个项目、5 项任务、3 个活动')
    expect(html).toContain('无法撤销')
    expect(html.indexOf('>取消</button>')).toBeGreaterThan(-1)
    expect(html.indexOf('>取消</button>')).toBeLessThan(html.indexOf('>确认替换并导入</button>'))
    expect(render(true)).not.toContain('<button')
    expect(render(true)).toContain('role="status"')
  })
})
