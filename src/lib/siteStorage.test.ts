import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

function installBrowser(hostname: string) {
  const open = vi.fn(() => { throw new Error('ISOLATED_TEST_DATABASE') })
  const data = new Map([
    ['student-affairs-steward:onboarding:v1', 'complete'],
    ['student-affairs-steward:workspace:v2', 'old test snapshot'],
  ])
  const localStorage = {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => data.set(key, value)),
    removeItem: vi.fn((key: string) => data.delete(key)),
  }
  vi.stubGlobal('window', { location: { hostname }, indexedDB: { open }, localStorage })
  return { open, data, localStorage }
}

describe('site-specific storage', () => {
  it('only enables the public recognition service with confirmed mode and model', async () => {
    installBrowser('student-affairs.site')
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ configured: true }))
      .mockResolvedValueOnce(Response.json({ configured: true, model: 'deepseek-v4-flash', code: 'READY', extractionOnly: true }))
    vi.stubGlobal('fetch', fetcher)
    const { ProxyDeepSeekExtractionService } = await import('./deepseekExtraction')
    const { ProxyDeepSeekService } = await import('./deepseek')
    const proxy = new ProxyDeepSeekExtractionService()
    await expect(proxy.status()).resolves.toMatchObject({ configured: false })
    await expect(proxy.status()).resolves.toMatchObject({ configured: true })
    await expect(new ProxyDeepSeekService().status()).resolves.toMatchObject({ configured: false })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['student-affairs.site', 'student-affairs-public-e2'],
    ['preview.student-affairs.site', 'student-affairs-steward'],
    ['preview.example.pages.dev', 'student-affairs-steward'],
    ['localhost', 'student-affairs-steward'],
    ['student-affairs.site.example.org', 'student-affairs-steward'],
  ])('uses one consistent namespace for both database adapters at %s', async (host, namespace) => {
    const { open } = installBrowser(host)
    const { IndexedDbWorkspaceRepository } = await import('./repository')
    const { IndexedDbWorkspaceRecordStore } = await import('../domain/v2/repository')
    await expect(new IndexedDbWorkspaceRepository().load()).rejects.toThrow('ISOLATED_TEST_DATABASE')
    await expect(new IndexedDbWorkspaceRecordStore().read('current')).rejects.toThrow('ISOLATED_TEST_DATABASE')
    expect(open.mock.calls).toEqual([[namespace, 1], [namespace, 1]])
    const { storageKeys } = await import('./storage')
    expect(Object.values(storageKeys).every(key => key.startsWith(`${namespace}:`))).toBe(true)
  })

  it('starts the public site empty without reading the invitation site or inserting demo tasks', async () => {
    const { localStorage } = installBrowser('student-affairs.site')
    const { openWorkspace } = await import('./openWorkspace')
    const legacy = vi.fn(() => { throw new Error('NO_LEGACY_ACCESS') })
    const save = vi.fn(async () => {})
    const first = await openWorkspace(async () => null, save, () => true, legacy)
    expect(first).toMatchObject({ tasks: [], sources: [], drafts: [], projects: [], events: [] })
    expect(save).toHaveBeenCalledExactlyOnceWith(first)
    if (!first) throw new Error('Missing public workspace')
    expect(await openWorkspace(async () => first, save, () => true, legacy)).toBe(first)
    await expect(openWorkspace(async () => { throw new Error('BAD_READ') }, save, () => true, legacy))
      .rejects.toThrow('BAD_READ')
    expect(save).toHaveBeenCalledTimes(1)
    expect(legacy).not.toHaveBeenCalled()
    expect(localStorage.getItem).not.toHaveBeenCalled()
  })

  it('never reads, overwrites or removes a pilot localStorage key', async () => {
    const { localStorage, data } = installBrowser('student-affairs.site')
    const { shouldShowOnboarding, markOnboardingComplete } = await import('./onboarding')
    const { loadWorkspace, saveWorkspace } = await import('./storage')
    expect(shouldShowOnboarding()).toBe(true)
    markOnboardingComplete()
    expect(shouldShowOnboarding()).toBe(false)
    expect(loadWorkspace([], []).origin).toBe('fallback')
    expect(saveWorkspace([], [])).toBe(true)
    for (const [key] of [...localStorage.getItem.mock.calls, ...localStorage.setItem.mock.calls, ...localStorage.removeItem.mock.calls]) {
      expect(key).toMatch(/^student-affairs-public-e2:/)
    }
    expect(data.get('student-affairs-steward:workspace:v2')).toBe('old test snapshot')
  })
})
