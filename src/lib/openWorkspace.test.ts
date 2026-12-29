import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { demoTasks } from '../data/demo'
import { markOnboardingComplete, shouldShowOnboarding } from './onboarding'
import { storageKeys } from './storage'
import { openWorkspace } from './openWorkspace'
import { createWorkspaceData } from './workspace'
import App, { WorkspaceOpening } from '../App'
import { replaceAndRead } from './workspaceImport'

it('shows a recovery screen when a replaced workspace cannot be read back', () => {
  const html = renderToStaticMarkup(createElement(WorkspaceOpening, { state: 'replaced-unreadable' }))
  expect(html).toContain('已替换')
  expect(html).toContain('暂停')
  expect(html).toContain('重新加载工作区')
  expect(html).not.toContain('快速粘贴通知')
})

it.each(['missing', 'failed'])('pauses stale editing when the new workspace is %s', async mode => {
  const pause = vi.fn()
  const load = vi.fn(async () => {
    if (mode === 'failed') throw new Error('test read failure')
    return null
  })
  const replace = vi.fn(async () => ({ stale: true }))
  await expect(replaceAndRead(replace, load, pause)).rejects.toThrow('WORKSPACE_REPLACED_UNREADABLE')
  expect(replace).toHaveBeenCalledOnce()
  expect(load).toHaveBeenCalledOnce()
  expect(pause).toHaveBeenCalledOnce()
})

it('keeps the existing view on validation failure and uses only the fresh view after retry', async () => {
  const pause = vi.fn()
  const restored = createWorkspaceData([], [])
  const read = vi.fn(async () => restored)
  await expect(replaceAndRead(async () => { throw new Error('bad backup') }, read, pause)).rejects.toThrow('bad backup')
  expect(read).not.toHaveBeenCalled()
  await expect(replaceAndRead(async () => ({}), read, pause)).resolves.toBe(restored)
  expect(pause).not.toHaveBeenCalled()
})

it('renders only the loading page until the first workspace read completes', () => {
  const html = renderToStaticMarkup(createElement(App))
  expect(html.includes('正在恢复本机工作区')).toBe(true)
  expect(html.includes('app-shell')).toBe(false)
  expect(html.includes('<button')).toBe(false)
})

it('keeps the workspace closed on failure and offers a reload', () => {
  const html = renderToStaticMarkup(createElement(WorkspaceOpening, { state: 'failed' }))
  expect(html).toContain('role="alert"')
  expect(html).toContain('重新加载工作区')
  expect(html).not.toContain('app-shell')
  expect(html.match(/<button/g)).toHaveLength(1)
})

const active = () => true
const emptyStorage = () => ({ getItem: () => null, setItem: vi.fn() })

it('keeps restored tasks and intentionally empty workspaces without seeding either one', async () => {
  const save = vi.fn()
  const legacy = vi.fn(emptyStorage)
  for (const saved of [createWorkspaceData([], []), createWorkspaceData(demoTasks.slice(0, 1), [])]) {
    expect(await openWorkspace(async () => saved, save, active, legacy)).toBe(saved)
  }
  expect(legacy).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('never initializes on a failed or superseded read', async () => {
  const save = vi.fn()
  const legacy = vi.fn(emptyStorage)
  await expect(openWorkspace(async () => { throw new Error('read') }, save, active, legacy)).rejects.toThrow('read')
  let current = true
  const opening = openWorkspace(async () => null, save, () => current, legacy)
  current = false
  expect(await opening).toBeUndefined()
  expect(legacy).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('waits for the first successful save before showing a new demo workspace', async () => {
  let finish!: () => void
  const save = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  const ready = vi.fn()
  const opening = openWorkspace(async () => null, save, active, emptyStorage).then(ready)
  await Promise.resolve()
  expect(save).toHaveBeenCalledOnce()
  expect(ready).not.toHaveBeenCalled()
  finish()
  await opening
  expect(ready).toHaveBeenCalledWith(expect.objectContaining({ tasks: expect.arrayContaining([expect.objectContaining({ id: demoTasks[0].id })]) }))
  await expect(openWorkspace(async () => null, async () => { throw new Error('save') }, active, emptyStorage)).rejects.toThrow('save')
})

it('retains the legacy workspace and never merges missing rows with demo tasks', async () => {
  const save = vi.fn()
  const source = { id: 'legacy', title: '旧通知' }
  const restored = await openWorkspace(async () => null, save, active, () => ({
    ...emptyStorage(),
    getItem: key => key.endsWith('sources:v1') ? JSON.stringify([source]) : null,
  }))
  expect(restored?.tasks).toEqual([])
  expect(restored?.sources).toMatchObject([source])
  expect(save).toHaveBeenCalledExactlyOnceWith(restored)
})

it('does not seed over unreadable storage and keeps optional onboarding separate', async () => {
  const save = vi.fn()
  const blocked = () => { throw new Error('blocked') }
  await expect(openWorkspace(async () => null, save, active, blocked)).rejects.toThrow('blocked')
  await expect(openWorkspace(async () => null, save, active, () => ({
    ...emptyStorage(), getItem: () => '{',
  }))).rejects.toThrow('LEGACY_WORKSPACE_UNREADABLE')
  expect(save).not.toHaveBeenCalled()
  vi.stubGlobal('window', Object.defineProperty({}, 'localStorage', { get: blocked }))
  try {
    expect(shouldShowOnboarding()).toBe(false)
    expect(() => markOnboardingComplete()).not.toThrow()
  } finally {
    vi.unstubAllGlobals()
  }
})

const task = { id: 'todo', title: '旧作业', deadline: '2027-05-01' }
const source = { id: 'message', title: '旧通知' }

function storedRows(current?: string, tasks?: string, sources?: string) {
  const values = new Map([
    [storageKeys.workspace, current],
    [storageKeys.legacyTasks, tasks],
    [storageKeys.legacySources, sources],
  ])
  return () => ({ getItem: (key: string) => values.get(key) ?? null, setItem: vi.fn() })
}

function snapshot(tasks: unknown[], sources: unknown[]) {
  return JSON.stringify({ schemaVersion: 2, tasks, sources })
}

it.each([
  ['broken v2 and stale v1', storedRows('{', JSON.stringify([task]), '[]')],
  ['missing v2 array and stale v1', storedRows('{"schemaVersion":2,"tasks":[]}', '[]', '[]')],
  ['v1 broken tasks', storedRows(undefined, '{', JSON.stringify([source]))],
  ['v1 broken sources', storedRows(undefined, JSON.stringify([task]), 'null')],
  ['v1 silently shortened sources', storedRows(undefined, '[]', JSON.stringify([source, {}]))],
  ['v1 entirely filtered tasks', storedRows(undefined, '[{}]')],
  ['v2 silently shortened tasks', storedRows(snapshot([task, { id: 'invalid' }], [source]))],
  ['v2 entirely filtered sources', storedRows(snapshot([], [null]))],
] as const)('does not save partial data from %s', async (_label, storage) => {
  const save = vi.fn()
  await expect(openWorkspace(async () => null, save, active, storage)).rejects.toThrow('LEGACY_WORKSPACE_UNREADABLE')
  expect(save).not.toHaveBeenCalled()
})

it.each([
  { materials: [{ name: '证明' }, {}] },
  { reminders: [{ channel: 'browser' }, { channel: 'unsupported' }] },
  { history: [null] },
  { sourceIds: ['message', null] },
  { dependencies: 'invalid' },
])('stops if an old task loses a child entry in %o', async child => {
  const save = vi.fn()
  const data = storedRows(snapshot([{ ...task, ...child }], [source]))
  await expect(openWorkspace(async () => null, save, active, data)).rejects.toThrow('LEGACY_WORKSPACE_UNREADABLE')
  expect(save).not.toHaveBeenCalled()
})

it('preserves task children and does not infer a storage permission error from damaged old records', async () => {
  const complete = { ...task, materials: [{ name: '证明' }], sourceIds: ['message'], history: [], reminders: [] }
  const restored = await openWorkspace(async () => null, vi.fn(), active, storedRows(snapshot([complete], [source])))
  expect(restored?.tasks[0]).toMatchObject({ materials: [{ name: '证明' }], sourceIds: ['message'] })
  const html = renderToStaticMarkup(createElement(WorkspaceOpening, { state: 'legacy-unreadable' }))
  expect(html).toContain('旧版')
  expect(html).toContain('请勿清除')
  expect(html).not.toContain('app-shell')
})

it('accepts a complete v2 instead of a damaged v1 and keeps an explicitly empty v1', async () => {
  const recovered = await openWorkspace(async () => null, vi.fn(), active,
    storedRows(snapshot([task], [source]), '{', '{}'))
  expect(recovered?.tasks).toMatchObject([task])
  expect(recovered?.sources).toMatchObject([source])
  const empty = await openWorkspace(async () => null, vi.fn(), active, storedRows(undefined, '[]'))
  expect(empty?.tasks).toEqual([])
  expect(empty?.sources).toEqual([])
})
