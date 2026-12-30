import type { KnowledgeCitation } from './knowledge'
import { isPublicSite } from './siteStorage'

export interface DeepSeekRequest {
  question: string
  context: Array<{ title: string; kind: string; excerpt: string }>
}

export interface DeepSeekResponse {
  answer: string
  citations?: KnowledgeCitation[]
}

export interface DeepSeekService {
  status(): Promise<{ configured: boolean }>
  ask(request: DeepSeekRequest): Promise<DeepSeekResponse>
}

function errorMessage(value: unknown, fallback: string): string {
  if (typeof value !== 'object' || value === null) return fallback
  const message = (value as { message?: unknown }).message
  return typeof message === 'string' && message.trim() ? message : fallback
}

export class ProxyDeepSeekService implements DeepSeekService {
  private canAsk = false

  constructor(private readonly endpoint = '/api/deepseek') {}

  async status(): Promise<{ configured: boolean }> {
    this.canAsk = false
    if (isPublicSite) return { configured: false }
    try {
      const response = await fetch(`${this.endpoint}/status`, { headers: { Accept: 'application/json' }, cache: 'no-store' })
      if (!response.ok) return { configured: false }
      const data: unknown = await response.json()
      this.canAsk = typeof data === 'object' && data !== null && 'configured' in data && data.configured === true
        && (!('extractionOnly' in data) || data.extractionOnly === false)
      return { configured: this.canAsk }
    } catch {
      return { configured: false }
    }
  }

  async ask(request: DeepSeekRequest): Promise<DeepSeekResponse> {
    if (!this.canAsk) throw new Error('云端问答和报告未启用。')
    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(request),
    })
    const data: unknown = await response.json().catch(() => null)
    if (!response.ok) throw new Error(errorMessage(data, 'DeepSeek 服务暂时无法响应'))
    if (typeof data !== 'object' || data === null || typeof (data as { answer?: unknown }).answer !== 'string') {
      throw new Error('DeepSeek 服务返回了无法识别的结果')
    }
    return data as DeepSeekResponse
  }
}
