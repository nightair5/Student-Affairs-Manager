import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IntakePanel } from '../components/IntakePanel'
import { DashboardPage } from '../pages/DashboardPage'
import { ProxyDeepSeekService } from './deepseek'
import { ProxyDeepSeekExtractionService } from './deepseekExtraction'
import { extractionNotice } from './extractionNotice'

afterEach(() => vi.unstubAllGlobals())

describe('public extraction only', () => {
  it('discloses limits and the outbound content before either submission path', () => {
    const shared = {
      smartExtractionStatus: 'connected' as const,
      extractionDetails: { configured: true, extractionOnly: true, remaining: 11 },
    }
    const dashboard = createElement(DashboardPage, {
      ...shared, tasks: [], projects: [], pendingReviewCount: 0,
      onQuickCapture: vi.fn(), onOpenIntake: vi.fn(), onOpenTask: vi.fn(), onCompleteTask: vi.fn(),
      onStartTask: vi.fn(), onSnoozeTask: vi.fn(), onTogglePinTask: vi.fn(), onShowTasks: vi.fn(), onShowInbox: vi.fn(),
    })
    const intake = createElement(IntakePanel, { ...shared, onClose: vi.fn(), onSubmitIntake: vi.fn() })
    for (const html of [dashboard, intake].map(view => renderToStaticMarkup(view))) {
      expect(html).toContain('11 次调用')
      expect(html).toContain('已有任务、项目不会发送')
      expect(html).toContain('待首次识别')
      expect(html).not.toContain('已连接')
    }
  })

  it('does not present a temporarily busy server as an exhausted daily allowance', async () => {
    const status = (code: string) => Response.json({ code, configured: false, extractionOnly: true, remaining: 0 })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(status('OPEN_BUSY')).mockResolvedValueOnce(status('OPEN_DAILY_LIMIT')))
    const service = new ProxyDeepSeekExtractionService()
    expect((await service.status()).remaining).toBeUndefined()
    expect((await service.status()).remaining).toBe(0)
  })

  it('sends only the current notice and its necessary metadata with same-origin credentials', async () => {
    const post = vi.fn<typeof fetch>(async () =>
      Response.json({ code: 'OPEN_DAILY_LIMIT', message: '今日额度已用完。' }, { status: 429 }))
    vi.stubGlobal('fetch', post)
    const proxy = new ProxyDeepSeekExtractionService()
    const input = {
      sourceType: 'file' as const, sourceTitle: 'example.pdf', fileName: 'example.pdf', fileHash: 'secret-file-hash',
      content: '请提交测试报名表。', now: new Date('2027-01-01T10:00:00Z'), url: 'https://example.org/private',
      projects: [{ title: '旧项目' }], tasks: [{ title: '旧任务' }], extra: 'unrelated',
    }
    await expect(proxy.recognize(input)).rejects.toThrow('今日额度已用完。')
    expect(post).toHaveBeenCalledTimes(1)
    const [url, init] = post.mock.calls[0]
    expect(url).toBe('/api/deepseek/extract')
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin' })
    expect(JSON.parse(String(init?.body))).toEqual({
      sourceType: 'file', sourceTitle: '', content: input.content, referenceTime: input.now.toISOString(),
      timezone: expect.any(String), projectCandidates: [], existingTasks: [],
    })
    await expect(proxy.recognize({ sourceType: 'link', url: input.url, content: '  ' })).rejects.toThrow()
    await expect(proxy.recognize({ sourceType: 'text', content: input.url })).rejects.toThrow()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('distinguishes proxy configuration from a successful model response and disables unrelated services', async () => {
    const fetcher = vi.fn(async () => Response.json({
      configured: true, model: 'deepseek-v4-flash', extractionOnly: true, code: 'READY', remaining: 12,
    }))
    vi.stubGlobal('fetch', fetcher)
    const status = await new ProxyDeepSeekExtractionService().status()
    expect(status).toMatchObject({ configured: true, extractionOnly: true, remaining: 12 })
    const info = extractionNotice('connected', status)
    expect(info.label).toContain('已配置')
    expect(info.label).not.toContain('已连接')
    expect(info.limits).toContain('20 次')
    expect(info.limits).toContain('80 次')
    expect(info.limits).toContain('30 天预算共 30 元')
    expect(info.limits).toContain('12 次调用')
    expect(extractionNotice('connected', { ...status, verified: true }).label).toContain('已连接')
    const chat = new ProxyDeepSeekService()
    await expect(chat.status()).resolves.toEqual({ configured: false })
    await expect(chat.ask({ question: '请做本机报告', context: [] })).rejects.toThrow('未启用')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('shows a service limit and local fallback without claiming a connection', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      configured: false, code: 'OPEN_BUDGET_LIMIT', message: '预算已用完。', extractionOnly: true, remaining: 0,
    })))
    const status = await new ProxyDeepSeekExtractionService().status()
    expect(status.configured).toBe(false)
    const info = extractionNotice('unavailable', status)
    expect(info.send).toContain('预算已用完。')
    expect(info.send).toContain('不会上传通知正文')
    expect(info.limits).toContain('0 次调用')
  })
})
