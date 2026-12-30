import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const dayMs = 86_400_000
export const openWindowMs = 30 * dayMs
const dailyPersonalLimit = 20
const dailyGlobalLimit = 80
const opaque = /^[a-zA-Z0-9_-]{43}$/u
const randomId = () => randomBytes(32).toString('base64url')
const beijingDay = (timestamp) => Math.floor((timestamp + 8 * 3_600_000) / dayMs)
const tag = (secret, label, value) => createHmac('sha256', secret).update(label).update(':').update(value).digest('base64url')

// Use a new directory per deployment window. Never recreate the file on restart.
// An interrupted write or abandoned lock disables the cloud service until reviewed.
function writeState(file, state) {
  const temp = file + '.next'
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

function locked(file, run) {
  const lock = file + '.lock'
  mkdirSync(lock, { mode: 0o700 })
  try { return run() } finally { rmdirSync(lock) }
}

export function initializeQuota(file, startMs) {
  if (!Number.isSafeInteger(startMs)) throw new Error('OPEN_START_REQUIRED')
  locked(file, () => {
    // Exclusive create prevents accidental reset of the session secret and counters.
    const fd = openSync(file, 'wx', 0o600)
    closeSync(fd)
    writeState(file, { version: 1, startMs, secret: randomId(), day: beijingDay(startMs), total: 0, ips: {}, sessions: {} })
  })
}

function validCounters(counts, total) {
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return false
  let sum = 0
  for (const [id, value] of Object.entries(counts)) {
    if (!opaque.test(id) || !Number.isSafeInteger(value) || value < 1 || value > dailyPersonalLimit) return false
    sum += value
  }
  return sum === total
}

function readState(file, startMs, day) {
  const info = lstatSync(file)
  if (!info.isFile() || info.size > 32_768 || (process.platform !== 'win32' && (info.mode & 0o077))) throw new Error('OPEN_STATE_UNAVAILABLE')
  const state = JSON.parse(readFileSync(file, 'utf8'))
  if (state?.version !== 1 || state.startMs !== startMs || typeof state.secret !== 'string' || !opaque.test(state.secret)
    || !Number.isSafeInteger(state.day) || state.day < beijingDay(startMs) || state.day > day
    || !Number.isSafeInteger(state.total) || state.total < 0 || state.total > dailyGlobalLimit
    || !validCounters(state.ips, state.total) || !validCounters(state.sessions, state.total)) throw new Error('OPEN_STATE_UNAVAILABLE')
  if (state.day !== day) Object.assign(state, { day, total: 0, ips: {}, sessions: {} })
  return state
}

function sessionId(secret, cookie) {
  const pieces = cookie?.split('.')
  if (pieces?.length !== 2 || !pieces.every(item => opaque.test(item))) return null
  const [id, mac] = pieces
  return timingSafeEqual(Buffer.from(mac), Buffer.from(tag(secret, 'session', id))) ? id : null
}

// Count each actual upstream attempt, including a retry or a bounded repair.
// Only keyed day-specific identifiers are persisted, with at most 80 entries per map.
export function checkQuota({ file, startMs, nowMs, ip, cookie, issue = false, consume = false }) {
  if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(nowMs)) return { code: 'OPEN_STATE_UNAVAILABLE' }
  if (nowMs < startMs) return { code: 'OPEN_NOT_STARTED' }
  if (nowMs >= startMs + openWindowMs) return { code: 'OPEN_EXPIRED' }
  return locked(file, () => {
    const state = readState(file, startMs, beijingDay(nowMs))
    let id = sessionId(state.secret, cookie)
    let newCookie
    if (!id) {
      if (!issue || consume) return { code: 'OPEN_SESSION_REQUIRED' }
      id = randomId()
      newCookie = id + '.' + tag(state.secret, 'session', id)
    }
    const ipKey = tag(state.secret, 'ip-' + state.day, ip)
    const sid = tag(state.secret, 'sid-' + state.day, id)
    const remaining = Math.min(dailyGlobalLimit - state.total,
      dailyPersonalLimit - (state.ips[ipKey] ?? 0), dailyPersonalLimit - (state.sessions[sid] ?? 0))
    if (!remaining) return { code: 'OPEN_DAILY_LIMIT', remaining: 0 }
    if (consume) {
      state.total++
      state.ips[ipKey] = (state.ips[ipKey] ?? 0) + 1
      state.sessions[sid] = (state.sessions[sid] ?? 0) + 1
      writeState(file, state)
    }
    return { code: 'READY', newCookie, ipKey, remaining: remaining - Number(consume) }
  })
}
