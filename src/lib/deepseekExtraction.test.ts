import { describe, expect, it, vi } from 'vitest'
import { createSmartIntakeResult, ProxyDeepSeekExtractionService, type DeepSeekExtractionService } from './deepseekExtraction'
import type { ParsedSuggestion } from '../types'
import { buildLocalRecognition } from '../recognition/pipeline'
import { planIntakeRecognition } from './intakeRecognition'

const aiSuggestion: ParsedSuggestion = {
  id: 'ai-1',
  title: '提交报名表',
  category: '比赛',
  deadline: '2026-08-10T18:00',
  estimatedMinutes: 30,
  nextAction: '核对报名表字段',
  description: '提交比赛报名表',
  priority: '中',
  materials: ['报名表'],
  evidence: '8月10日18:00提交报名表',
  confidence: '高',
}

function service(result: ParsedSuggestion[] | Error): DeepSeekExtractionService {
  return {
    status: async () => ({ configured: true, model: 'deepseek-v4-flash' }),
    extract: async () => {
      if (result instanceof Error) throw result
      return result
    },
  }
}

describe('intake connection at submission', () => {
  const input = { sourceType: 'text' as const, content: '8月10日18:00提交报名表' }
  const local = buildLocalRecognition({
    ...input, sourceTitle: '测试通知', referenceTime: new Date('2026-08-02T08:00:00+08:00'),
    timezone: 'Asia/Shanghai', projects: [], tasks: [],
  })

  it.each(['checking', 'unavailable'] as const)('keeps content on device when %s', async (status) => {
    const online = vi.fn(async () => local)
    const plan = planIntakeRecognition(input, status, local, online)
    expect(plan.metadata).toMatchObject({ provider: 'local-rules', modelName: 'local-rules', promptVersion: local.promptVersion })
    expect(await plan.execute()).toBe(local)
    expect(online).not.toHaveBeenCalled()
  })

  it('does not send manual entries or links with no text even when connected', async () => {
    const online = vi.fn(async () => local)
    const manual = planIntakeRecognition({ ...input, manualSuggestion: aiSuggestion }, 'connected', local, online)
    const link = planIntakeRecognition({ sourceType: 'link', url: 'https://example.org/', content: ' ' }, 'connected', local, online)
    expect(manual.metadata.provider).toBe('manual')
    expect(link.metadata.provider).toBe('local-rules')
    await Promise.all([manual.execute(), link.execute()])
    expect(online).not.toHaveBeenCalled()
  })

  it('defers a connected submission until the saved capture is ready', async () => {
    const online = vi.fn(async () => ({ ...local, modelName: 'deepseek-v4-flash' }))
    const plan = planIntakeRecognition(input, 'connected', local, online)
    expect(plan.metadata.provider).toBe('deepseek')
    expect(online).not.toHaveBeenCalled()
    expect((await plan.execute()).modelName).toBe('deepseek-v4-flash')
    expect(online).toHaveBeenCalledTimes(1)
  })
})

describe('smart intake', () => {
  it('uses DeepSeek suggestions while keeping the source locally traceable', async () => {
    const result = await createSmartIntakeResult({
      sourceType: 'text',
      content: '8月10日18:00提交报名表',
      now: new Date('2026-08-02T08:00:00+08:00'),
    }, service([aiSuggestion]))

    expect(result.method).toBe('deepseek-v4-flash')
    expect(result.source.extractionMethod).toBe('deepseek-v4-flash')
    expect(result.suggestions).toEqual([aiSuggestion])
  })

  it('falls back to local rules without losing the source when the proxy is unavailable', async () => {
    const result = await createSmartIntakeResult({
      sourceType: 'text',
      content: '8月10日18:00提交报名表',
      now: new Date('2026-08-02T08:00:00+08:00'),
    }, service(new Error('DeepSeek 尚未配置服务端密钥。')))

    expect(result.method).toBe('local-rules')
    expect(result.fallbackReason).toContain('尚未配置')
    expect(result.suggestions[0].title).toBe('提交报名表')
  })

  it('does not send a bare link to DeepSeek as if it were webpage content', async () => {
    let called = false
    const proxy: DeepSeekExtractionService = {
      status: async () => ({ configured: true }),
      extract: async () => { called = true; return [aiSuggestion] },
    }
    const result = await createSmartIntakeResult({
      sourceType: 'link', content: '', url: 'https://example.edu/notice', sourceTitle: '学院通知',
    }, proxy)

    expect(called).toBe(false)
    expect(result.method).toBe('local-rules')
    expect(result.fallbackReason).toContain('尚未读取')
  })

  it('sends only server-extracted link text to DeepSeek', async () => {
    let received = ''
    const proxy: DeepSeekExtractionService = {
      status: async () => ({ configured: true }),
      extract: async (input) => { received = input.content; return [aiSuggestion] },
    }
    const result = await createSmartIntakeResult({
      sourceType: 'link',
      content: '8月10日18:00提交报名表',
      url: 'https://example.edu/notice',
      sourceTitle: '学院通知',
    }, proxy)

    expect(received).toBe('8月10日18:00提交报名表')
    expect(result.method).toBe('deepseek-v4-flash')
  })

  it('deduplicates identical in-flight requests and caches by prompt version', async () => {
    const recognition = buildLocalRecognition({ sourceType: 'text', sourceTitle: '比赛通知', content: '8月10日18:00提交报名表', referenceTime: new Date('2026-08-02T08:00:00+08:00'), timezone: 'Asia/Shanghai', projects: [], tasks: [] })
    const fetchMock = vi.fn(async () => Response.json({ result: recognition }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const proxy = new ProxyDeepSeekExtractionService('/api/deepseek')
      const input = { sourceType: 'text' as const, sourceTitle: '比赛通知', content: '8月10日18:00提交报名表', now: new Date('2026-08-02T08:00:00+08:00') }
      const [first, second] = await Promise.all([proxy.recognize(input), proxy.recognize(input)])
      const cached = await proxy.recognize(input)
      expect(first.schemaVersion).toBe('2.0')
      expect(second).toEqual(first)
      expect(cached).toEqual(first)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
