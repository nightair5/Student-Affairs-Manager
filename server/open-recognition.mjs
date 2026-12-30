import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createWorker, validateExtractionRequest } from '../cloudflare/worker.mjs'
import { RECOGNITION_PROMPT_VERSION } from '../cloudflare/recognition.mjs'
import { RECOGNITION_PIPELINE_VERSION } from '../cloudflare/model-gateway.mjs'
import { createBoundedFlashFetch } from './flash-ledger.mjs'
import { checkQuota, initializeQuota, openWindowMs } from './open-quota.mjs'

const model = 'deepseek-v4-flash'
const cookieName = '__Host-sam-open'
const messages = {
  READY: '已配置云端通知整理，实际结果以本次请求为准。',
  DEEPSEEK_NOT_CONFIGURED: '云端识别尚未配置，仍可使用本机整理。',
  OPEN_NOT_STARTED: '云端识别尚未开放，仍可使用本机整理。',
  OPEN_EXPIRED: '本轮云端识别服务已到期，仍可使用本机整理。',
  OPEN_DAILY_LIMIT: '今日云端识别次数已用完，北京时间零点恢复。仍可使用本机整理。',
  OPEN_BUDGET_LIMIT: '本轮云端识别预算不足或已暂停，仍可使用本机整理。',
  OPEN_BUSY: '云端正在处理其他请求，请稍后刷新。仍可使用本机整理。',
  OPEN_PAUSED: '上游状态暂时无法确认，已暂停云端整理。仍可使用本机整理。',
  OPEN_SESSION_REQUIRED: '当前识别会话无效，请刷新页面。仍可使用本机整理。',
  OPEN_STATE_UNAVAILABLE: '无法核对云端识别额度，仍可使用本机整理。',
}

function assertSeparate(stateDir, staticDir) {
  const relativePath = relative(staticDir, stateDir)
  if (!isAbsolute(relativePath) && relativePath !== '..' && !relativePath.startsWith('..' + sep)) throw new Error('OPEN_STATE_PATH')
  if (resolve(stateDir).split(sep).includes('student-affairs-pilot')) throw new Error('OPEN_STATE_PATH')
}

function privateDirectory({ stateDir, staticDir }) {
  assertSeparate(realpathSync(stateDir), realpathSync(staticDir))
  const info = lstatSync(stateDir)
  if (!info.isDirectory() || (process.platform !== 'win32' && (info.mode & 0o077))) throw new Error('OPEN_STATE_PATH')
}

function budgetSettings(config, fetcher) {
  // A 30×24 hour window may span 31 Beijing dates. Per-date quotas are independent.
  return { file: join(config.stateDir, 'flash.json'), maxCalls: 31 * 80, limitMicroCny: 30_000_000, fetcher }
}

export function initializeOpenWindow(config) {
  if (!Number.isSafeInteger(config.startMs)) throw new Error('OPEN_START_REQUIRED')
  assertSeparate(config.stateDir, config.staticDir)
  mkdirSync(config.stateDir, { recursive: true, mode: 0o700 })
  privateDirectory(config)
  if (readdirSync(config.stateDir).length) throw new Error('OPEN_DIRECTORY_IN_USE')
  initializeQuota(join(config.stateDir, 'quota.json'), config.startMs)
  createBoundedFlashFetch({ ...budgetSettings(config, fetch), initialize: true })
}

function readCookie(header) {
  const matches = (header ?? '').split(';').map(part => part.trim()).filter(part => part.startsWith(cookieName + '='))
  return matches.length === 1 ? matches[0].slice(cookieName.length + 1) : undefined
}

function clientResponse(config, quota, status = 200) {
  const { code, remaining } = quota
  const expiresAt = Number.isSafeInteger(config.startMs) ? new Date(config.startMs + openWindowMs).toISOString() : null
  return Response.json({
    configured: code === 'READY', model, extractionOnly: true, promptVersion: RECOGNITION_PROMPT_VERSION,
    pipelineVersion: RECOGNITION_PIPELINE_VERSION, expiresAt, remaining: remaining ?? 0,
    code, message: messages[code], ...(status !== 200 ? { error: code } : {}),
  }, {
    status,
    headers: quota.newCookie ? {
      'set-cookie': cookieName + '=' + quota.newCookie + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000',
    } : {},
  })
}

function unavailable(config, code) {
  const status = code === 'OPEN_SESSION_REQUIRED' ? 403
    : code === 'OPEN_BUDGET_LIMIT' || code === 'OPEN_DAILY_LIMIT' ? 429 : 503
  return clientResponse(config, { code }, status)
}

function validatePayload(body) {
  let payload
  try { payload = JSON.parse(body) } catch { return 'INVALID_REQUEST' }
  const invalid = validateExtractionRequest(payload)
  if (invalid) return invalid
  if (payload.projectCandidates?.length || payload.existingTasks?.length) return 'EXTRACTION_CONTEXT_NOT_ALLOWED'
  if (/^https?:\/\/\S+$/iu.test(payload.content.trim())) return 'DEEPSEEK_LINK_TEXT_REQUIRED'
  if (/data:[^,\s]{1,120};base64,/iu.test(payload.content)) return 'DEEPSEEK_CONTENT_INVALID'
  return null
}

// Keep the Worker's 8/minute burst limit without retaining unlimited IP entries.
function boundedBurstLimiter(now) {
  const clients = new Map()
  return key => {
    const time = now()
    for (const [id, value] of clients) if (value.resetAt <= time) clients.delete(id)
    if (!clients.has(key)) {
      if (clients.size >= 1024) return true
      clients.set(key, { count: 0, resetAt: time + 60_000 })
    }
    return ++clients.get(key).count > 8
  }
}

export function createOpenRecognition(config, { fetcher = fetch, now = Date.now } = {}) {
  const sessions = new AsyncLocalStorage()
  let ledger
  let dispatching = false
  const file = join(config.stateDir, 'quota.json')
  const available = (session, options = {}) => {
    if (!config.apiKey) return { code: 'DEEPSEEK_NOT_CONFIGURED' }
    try {
      privateDirectory(config)
      const request = { file, startMs: config.startMs, nowMs: now(), ip: session.ip, cookie: session.cookie }
      const quota = checkQuota({ ...request, issue: options.issue })
      if (quota.code !== 'READY') return quota
      if (existsSync(join(config.stateDir, 'flash.json.lock'))) return { code: 'OPEN_STATE_UNAVAILABLE' }
      ledger ??= createBoundedFlashFetch(budgetSettings(config, fetcher))
      const summary = ledger.summary()
      if (dispatching) return { code: 'OPEN_BUSY' }
      if (summary.paused) return { code: 'OPEN_PAUSED' }
      if (!summary.canDispatch) return { code: 'OPEN_BUDGET_LIMIT' }
      return options.consume ? checkQuota({ ...request, consume: true }) : quota
    } catch { return { code: 'OPEN_STATE_UNAVAILABLE' } }
  }

  const worker = createWorker({
    isRateLimited: boundedBurstLimiter(now),
    fetcher: async (target, init) => {
      // Only requests produced by the real extraction Worker can reach the ledger.
      const session = sessions.getStore()
      if (!session || target !== 'https://api.deepseek.com/chat/completions' || init.method !== 'POST') return new Response(null, { status: 403 })
      const data = JSON.parse(init.body)
      if (data.model !== model || data.thinking?.type !== 'disabled' || data.tools || data.stream) return new Response(null, { status: 403 })
      const quota = available(session, { consume: true })
      if (quota.code !== 'READY') {
        session.blocked = quota.code
        return new Response(null, { status: 403 })
      }
      dispatching = true
      try {
        return await ledger.fetch(target, { ...init, redirect: 'error' })
      } finally { dispatching = false }
    },
  })

  return {
    status(ip, header) {
      return clientResponse(config, available({ ip, cookie: readCookie(header) }, { issue: true }))
    },
    async extract(ip, header, body) {
      const session = { ip, cookie: readCookie(header) }
      const quota = available(session)
      if (quota.code !== 'READY') return unavailable(config, quota.code)
      const error = validatePayload(body)
      if (error) return Response.json({ error, message: '请检查通知正文和参考时间，仅提交本次要整理的文字。' }, { status: 400 })
      const request = new Request(config.origin + '/api/deepseek/extract', {
        method: 'POST', body,
        headers: { 'content-type': 'application/json', origin: config.origin, 'cf-connecting-ip': quota.ipKey },
      })
      const { apiKey } = config
      const result = await sessions.run(session, () => worker.fetch(request, { DEEPSEEK_API_KEY: apiKey }))
      if (session.blocked) return unavailable(config, session.blocked)
      if (!result.ok && result.status >= 429) {
        const after = available(session)
        if (after.code !== 'READY') return unavailable(config, after.code)
      }
      return result
    },
  }
}
