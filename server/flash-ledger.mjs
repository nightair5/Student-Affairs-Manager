import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'

// DeepSeek Flash, uncached peak CNY per million tokens, checked 2026-12-30.
// These are upper bounds for enforcing a limit, never invoice amounts.
const maxInput = 1_048_576
const maxOutput = 6000
const peak = (input, output) => input * 2 + output * 8
const reserve = peak(maxInput, maxOutput)
// Flash off-peak rates are half the uncached peak (pricing checked 2027-01-01).
// Restrict the exception to the 2,000-call evaluation account, plain short
// prompts, and the interior of the Beijing night window, well away from 09:00.
// Receipts, including all past usage, continue to be charged at peak.
const nightReserve = reserve / 2
function evaluationNight() {
  const hour = (new Date().getUTCHours() + 8) % 24
  return hour >= 20 || hour < 6
}
const endpoint = 'https://api.deepseek.com/chat/completions'
const count = n => Number.isSafeInteger(n) && n >= 0
const blocked = () => Response.json({ code: 'MODEL_BUDGET_CLOSED' }, { status: 403 })
function allowed(url, init) {
  try {
    if (String(url) !== endpoint || init.method !== 'POST') return false
    const body = JSON.parse(init.body)
    return body.model === 'deepseek-v4-flash' && body.thinking?.type === 'disabled'
      && body.response_format?.type === 'json_object' && count(body.max_tokens)
      && body.max_tokens > 0 && body.max_tokens <= maxOutput
      && Object.keys(body).every(k => ['model', 'thinking', 'temperature', 'max_tokens', 'response_format', 'messages'].includes(k))
      && body.messages?.length === 2 && body.messages[0].role === 'system' && body.messages[1].role === 'user'
      && body.messages.every(m => typeof m.content === 'string')
  } catch { return false }
}

function persist(file, state) {
  const temp = file + '.' + randomUUID() + '.tmp'
  const fd = openSync(temp, 'wx', 0o600)
  try {
    writeFileSync(fd, JSON.stringify(state))
    fsyncSync(fd)
  } finally { closeSync(fd) }
  renameSync(temp, file)
  if (process.platform !== 'win32') {
    const dir = openSync(dirname(file), 'r')
    try { fsyncSync(dir) } finally { closeSync(dir) }
  }
}

export function createBoundedFlashFetch({ file, maxCalls, limitMicroCny, fetcher = fetch, initialize = false }) {
  if (!isAbsolute(file) || !count(maxCalls) || !count(limitMicroCny)) throw new Error('INVALID_LEDGER_CONFIG')
  const evaluation = maxCalls === 2000 && limitMicroCny === 30_000_000
  const nextReserve = () => evaluation && evaluationNight() ? nightReserve : reserve
  function read() {
    const st = lstatSync(file)
    if (!st.isFile() || (process.platform !== 'win32' && (st.mode & 0o077))) throw new Error('UNSAFE_LEDGER')
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (data.version !== 1 || data.maxCalls !== maxCalls || data.limitMicroCny !== limitMicroCny
      || !count(data.calls) || data.calls > maxCalls || typeof data.paused !== 'boolean'
      || !count(data.inputTokens) || !count(data.outputTokens) || !count(data.settledCalls)
      || data.settledMicroCny !== peak(data.inputTokens, data.outputTokens)
      || !data.pending || typeof data.pending !== 'object' || Array.isArray(data.pending)
      || data.settledCalls + Object.keys(data.pending).length !== data.calls
      || !Object.values(data.pending).every(v => v === reserve || (evaluation && v === nightReserve))
      || data.settledMicroCny + Object.values(data.pending).reduce((a, b) => a + b, 0) > limitMicroCny) throw new Error('INVALID_LEDGER')
    return data
  }
  function change(fn, first = false) {
    const lock = file + '.lock'
    const fd = openSync(lock, 'wx', 0o600)
    try {
      if (first && existsSync(file)) throw new Error('LEDGER_ALREADY_EXISTS')
      const data = first ? {
        version: 1, maxCalls, limitMicroCny, calls: 0, settledCalls: 0, settledMicroCny: 0,
        inputTokens: 0, outputTokens: 0, paused: false, pending: {},
      } : read()
      const answer = fn(data)
      persist(file, data)
      return answer
    } finally { closeSync(fd); unlinkSync(lock) }
  }
  if (initialize) change(() => {}, true)
  const summarize = (data, needed = nextReserve()) => {
    const { calls, inputTokens, outputTokens, settledCalls, settledMicroCny } = data
    const reservedMicroCny = Object.values(data.pending).reduce((a, b) => a + b, 0)
    // A restart while a request was outstanding requires review. Never resend it.
    const paused = data.paused || reservedMicroCny > 0
    return { calls, inputTokens, outputTokens, settledCalls, settledMicroCny, reservedMicroCny, paused,
      canDispatch: !paused && calls < maxCalls && settledMicroCny + reservedMicroCny + needed <= limitMicroCny }
  }
  return {
    summary: () => summarize(read()),
    async fetch(input, init) {
      if (!allowed(input, init)) return blocked()
      const held = nextReserve()
      if (held === nightReserve) {
        if (typeof init.body !== 'string' || Buffer.byteLength(init.body, 'utf8') > 65_536) return blocked()
        const body = JSON.parse(init.body)
        if (body.messages.some(m => Object.keys(m).length !== 2)
          || Object.keys(body.thinking).length !== 1 || Object.keys(body.response_format).length !== 1) return blocked()
      }
      const id = randomUUID()
      try {
        const accepted = change(data => {
          if (!summarize(data, held).canDispatch || held !== nextReserve()) return false
          data.calls++
          data.pending[id] = held
          return true
        })
        if (!accepted) return blocked()
      } catch { return blocked() }
      let response
      try {
        response = await fetcher(input, { ...init, redirect: 'error' })
        const payload = await response.clone().json()
        const incoming = payload?.usage?.prompt_tokens
        const outgoing = payload?.usage?.completion_tokens
        if (!count(incoming) || !count(outgoing) || incoming > maxInput || outgoing > maxOutput
          || incoming + outgoing === 0) throw new Error('MISSING_RECEIPT')
        change(data => {
          if (data.pending[id] !== held || data.settledMicroCny + peak(incoming, outgoing) > limitMicroCny) throw new Error('UNKNOWN_RESERVATION')
          delete data.pending[id]
          data.settledCalls++
          data.inputTokens += incoming
          data.outputTokens += outgoing
          data.settledMicroCny += peak(incoming, outgoing)
          if (!response.ok) data.paused = true
        })
        return response
      } catch {
        // The outstanding reservation also stops all other processes if writing fails.
        try { change(data => { data.paused = true }) } catch { /* fail closed */ }
        return blocked()
      }
    },
  }
}
