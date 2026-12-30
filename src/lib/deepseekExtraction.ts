import type { IntakeInput, IntakeResult } from './intake'
import { createIntakeResult } from './intake'
import type { ParsedSuggestion } from '../types'
import { isPublicSite } from './siteStorage'
import { parseRecognitionResult } from '../recognition/schema'
import { recognitionToLegacySuggestions } from '../recognition/pipeline'
import type { RecognitionResult } from '../recognition/types'
import { RECOGNITION_MODEL_NAME, RECOGNITION_PROMPT_VERSION } from '../recognition/prompt'

export type SmartExtractionMethod = 'deepseek-v4-flash' | 'local-rules'

export interface ExtractionStatus {
  configured: boolean
  model?: string
  extractionOnly?: boolean
  message?: string
  remaining?: number
  expiresAt?: string
}

export interface SmartIntakeResult extends IntakeResult {
  method: SmartExtractionMethod
  fallbackReason?: string
}

export interface DeepSeekExtractionService {
  status(): Promise<ExtractionStatus>
  extract(input: IntakeInput): Promise<ParsedSuggestion[]>
  recognize?(input: IntakeInput): Promise<RecognitionResult>
}

export class ExtractionServiceError extends Error {}

function serverMessage(value: unknown, fallback: string): string {
  if (typeof value !== 'object' || value === null) return fallback
  const message = (value as { message?: unknown }).message
  return typeof message === 'string' && message.trim() ? message.slice(0, 180) : fallback
}

export class ProxyDeepSeekExtractionService implements DeepSeekExtractionService {
  private readonly cache = new Map<string, RecognitionResult>()
  private readonly inFlight = new Map<string, Promise<RecognitionResult>>()

  constructor(private readonly endpoint = '/api/deepseek') {}

  async status(): Promise<ExtractionStatus> {
    try {
      const response = await fetch(`${this.endpoint}/status`, {
        headers: { Accept: 'application/json' }, cache: 'no-store', credentials: 'same-origin',
        signal: AbortSignal.timeout(8_000),
      })
      const data: unknown = await response.json()
      if (typeof data !== 'object' || data === null) return { configured: false }
      const record = data as Record<string, unknown>
      const extractionOnly = record.extractionOnly === true
      return {
        configured: response.ok && record.configured === true
          && (!isPublicSite || (extractionOnly && record.code === 'READY' && record.model === RECOGNITION_MODEL_NAME)),
        model: typeof record.model === 'string' ? record.model : undefined,
        extractionOnly,
        message: !record.configured && typeof record.message === 'string' ? record.message.slice(0, 180) : undefined,
        remaining: (record.code === 'READY' || record.code === 'OPEN_DAILY_LIMIT' || record.code === 'OPEN_BUDGET_LIMIT') && typeof record.remaining === 'number' && Number.isSafeInteger(record.remaining) && record.remaining >= 0
          ? record.remaining : undefined,
        expiresAt: typeof record.expiresAt === 'string' && Number.isFinite(Date.parse(record.expiresAt))
          ? record.expiresAt : undefined,
      }
    } catch {
      return { configured: false }
    }
  }

  async extract(input: IntakeInput): Promise<ParsedSuggestion[]> {
    const result = await this.recognize(input)
    const suggestions = recognitionToLegacySuggestions(result)
    if (!suggestions.length && result.sourceSummary.requiresAction) throw new Error('DeepSeek 没有返回可执行任务')
    return suggestions
  }

  async recognize(input: IntakeInput): Promise<RecognitionResult> {
    if (!input.content.trim() || input.manualSuggestion || /^https?:\/\/\S+$/iu.test(input.content.trim())) {
      throw new ExtractionServiceError('仅可发送当前通知正文。')
    }
    const body = {
      sourceType: input.sourceType,
      sourceTitle: input.sourceTitle === input.fileName ? '' : (input.sourceTitle ?? '').slice(0, 160),
      content: input.content.slice(0, 24_000),
      referenceTime: (input.now ?? new Date()).toISOString(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
      projectCandidates: [],
      existingTasks: [],
    }
    const serialized = JSON.stringify(body)
    const key = `${RECOGNITION_PROMPT_VERSION}:${requestHash(serialized)}`
    const cached = this.cache.get(key)
    if (cached) return structuredClone(cached)
    const running = this.inFlight.get(key)
    if (running) return running.then((result) => structuredClone(result))
    const request = this.requestRecognition(serialized).then((result) => {
      this.cache.set(key, result)
      if (this.cache.size > 20) this.cache.delete(this.cache.keys().next().value ?? key)
      return result
    }).finally(() => this.inFlight.delete(key))
    this.inFlight.set(key, request)
    return request.then((result) => structuredClone(result))
  }

  private async requestRecognition(body: string): Promise<RecognitionResult> {
    const controller = new AbortController()
    const timeout = globalThis.setTimeout(() => controller.abort(), isPublicSite ? 95_000 : 50_000)
    try {
      const response = await fetch(`${this.endpoint}/extract`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body,
        signal: controller.signal,
      })
      const data: unknown = await response.json().catch(() => null)
      if (!response.ok) throw new ExtractionServiceError(serverMessage(data, 'DeepSeek 智能整理暂时不可用。'))
      if (typeof data !== 'object' || data === null) throw new Error('DeepSeek 返回了无法识别的结果')
      return parseRecognitionResult((data as { result?: unknown }).result)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new ExtractionServiceError('DeepSeek 识别超时，可稍后重试。', { cause: error })
      }
      throw error
    } finally {
      globalThis.clearTimeout(timeout)
    }
  }
}

function requestHash(value: string): string {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16)
}

export async function createSmartIntakeResult(
  input: IntakeInput,
  service: DeepSeekExtractionService,
): Promise<SmartIntakeResult> {
  const localResult = createIntakeResult(input)
  if (input.sourceType === 'link' && !input.content.trim()) {
    return { ...localResult, method: 'local-rules', fallbackReason: '网页正文尚未读取，仅保存链接。' }
  }
  try {
    const suggestions = await service.extract(input)
    return {
      source: { ...localResult.source, extractionMethod: 'deepseek-v4-flash' },
      suggestions,
      method: 'deepseek-v4-flash',
    }
  } catch (error) {
    return {
      ...localResult,
      method: 'local-rules',
      fallbackReason: error instanceof Error ? error.message : 'DeepSeek 智能整理暂时不可用',
    }
  }
}
