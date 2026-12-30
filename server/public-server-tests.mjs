import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { RECOGNITION_PROMPT_VERSION } from '../cloudflare/recognition.mjs'
import { RECOGNITION_PIPELINE_VERSION } from '../cloudflare/model-gateway.mjs'
import { checkQuota, openWindowMs } from './open-quota.mjs'
import { initializeOpenWindow } from './open-recognition.mjs'
import { createPublicServer, loadPublicConfig } from './public-server.mjs'

const start = '2026-12-30T09:00:00+08:00'
const startMs = Date.parse(start)
const ip = '192.0.2.10'
const statusPath = '/api/deepseek/status'
const extractPath = '/api/deepseek/extract'
const sample = {
  sourceType: 'text', content: '请提交测试表。', sourceTitle: '匿名通知',
  referenceTime: start, timezone: 'Asia/Shanghai', projectCandidates: [], existingTasks: [],
}
const payload = JSON.stringify(sample)
const headers = { host: 'student-affairs.site', 'x-forwarded-proto': 'https', 'x-real-ip': ip }
const apiHeaders = { origin: 'https://student-affairs.site', 'content-type': 'application/json' }

function simulatedReply(usage = { prompt_tokens: 40, completion_tokens: 50 }) {
  const extracted = {
    schemaVersion: '2.0',
    sourceSummary: { title: '匿名通知', sourceType: 'text', notificationType: 'new_project', summary: sample.content, requiresAction: true },
    evidence: [{ id: 'e1', quotedText: '提交测试表', field: 'title' }],
    standaloneTasks: [{ tempId: 't1', title: '提交测试表', actionVerb: '提交', actionObject: '测试表', evidenceIds: ['e1'], inferenceLevel: 'explicit' }],
  }
  return Response.json({ choices: [{ message: { content: JSON.stringify(extracted) } }], usage })
}

function setup(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sam-open-server-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = loadPublicConfig({
    SAM_OPEN_START: start, SAM_OPEN_STATE_DIR: join(dir, 'open'),
    DEEPSEEK_API_KEY: 'test-key-for-worker-only', ...overrides,
  }, dir)
  mkdirSync(join(config.staticDir, 'assets'), { recursive: true })
  writeFileSync(join(config.staticDir, 'index.html'), '<html>mock public SPA</html>')
  writeFileSync(join(config.staticDir, 'assets', 'main-123.js'), 'export default 1')
  writeFileSync(join(config.staticDir, 'deployment.json'), '{"revision":"test"}')
  return config
}

async function startServer(t, config, options = {}) {
  const server = createPublicServer(config, {
    now: () => startMs,
    fetcher: async () => { throw new Error('Tests never call a live provider') },
    ...options,
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  function call(path, { method = 'GET', extra = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = request({
        host: '127.0.0.1', port: server.address().port, agent: false, method, path,
        headers: { ...headers, ...extra },
      }, res => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', chunk => { text += chunk })
        res.on('error', reject)
        res.on('end', () => resolve({
          status: res.statusCode, headers: res.headers, text,
          json: () => JSON.parse(text), cookie: res.headers['set-cookie']?.[0]?.split(';')[0],
        }))
      })
      req.on('error', reject)
      if (Array.isArray(body)) {
        for (const chunk of body) req.write(chunk)
        req.end()
      } else req.end(body)
    })
  }
  return {
    call, status: (extra = {}) => call(statusPath, { extra }),
    post: (cookie, body = payload, extra = {}) => call(extractPath, {
      method: 'POST', body, extra: { ...apiHeaders, ...(cookie ? { cookie } : {}), ...extra },
    }),
  }
}

test('open SPA remains usable with no cloud or pilot configuration', async t => {
  const config = setup(t, { DEEPSEEK_API_KEY: '', SAM_PUBLIC_HOST: '0.0.0.0', SAM_OPEN_START: '' })
  assert.equal(config.host, '127.0.0.1')
  assert.equal(config.port, 8788)
  const { call, status, post } = await startServer(t, config)
  const home = await call('/')
  assert.equal(home.status, 200)
  assert.equal(home.headers['set-cookie'], undefined)
  assert.match(home.text, /mock public SPA/)
  assert.equal((await call('/calendar')).text, home.text)
  assert.equal((await call('/calendar', { method: 'HEAD' })).text, '')
  assert.match((await call('/assets/main-123.js')).headers['content-type'], /javascript/)
  assert.equal((await call('/deployment.json')).json().revision, 'test')
  assert.equal((await call('/__pilot/login')).status, 410)
  assert.equal((await call('/__pilot/status')).status, 410)
  assert.equal((await call('/api/source/status')).json().configured, false)
  assert.equal((await call('/api/source/fetch', { method: 'POST' })).status, 404)
  assert.equal((await call('/api/deepseek', { method: 'POST' })).status, 404)
  assert.equal((await call('/api/deepseek/extract-multimodal', { method: 'POST' })).status, 404)
  assert.equal((await call('/assets/missing.js')).status, 404)
  assert.equal((await call('/.env')).status, 404)
  const info = await status()
  assert.equal(info.json().configured, false)
  assert.equal(info.json().code, 'DEEPSEEK_NOT_CONFIGURED')
  assert.equal(info.json().extractionOnly, true)
  assert.equal((await post()).status, 503)
  assert.throws(() => initializeOpenWindow(config), /OPEN_START_REQUIRED/)
})

test('real Worker in front of mock Flash validates only current notification and charges a receipt', async t => {
  const config = setup(t)
  initializeOpenWindow(config)
  assert.throws(() => initializeOpenWindow(config), /OPEN_DIRECTORY_IN_USE/)
  let calls = 0
  let sent
  const { call, status, post } = await startServer(t, config, {
    fetcher: async (target, init) => {
      calls++
      sent = { target, redirect: init.redirect, body: JSON.parse(init.body) }
      return simulatedReply()
    },
  })
  const info = await status()
  assert.equal(info.status, 200)
  assert.equal(info.json().configured, true)
  assert.equal(info.json().remaining, 20)
  assert.equal(info.json().promptVersion, RECOGNITION_PROMPT_VERSION)
  assert.equal(info.json().pipelineVersion, RECOGNITION_PIPELINE_VERSION)
  assert.equal(info.json().expiresAt, new Date(startMs + openWindowMs).toISOString())
  assert.match(info.headers['set-cookie'][0], /Path=\/; Secure; HttpOnly; SameSite=Strict/)
  assert.equal(info.headers['cache-control'], 'no-store')
  assert.equal(info.text.includes(config.apiKey), false)
  assert.equal((await post()).json().error, 'OPEN_SESSION_REQUIRED')
  assert.equal((await post(info.cookie + 'invalid')).status, 403)
  assert.equal((await post(info.cookie, payload, { origin: 'https://example.org' })).status, 403)
  assert.equal((await post(info.cookie, payload, { 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await call(extractPath, { method: 'POST', extra: { cookie: info.cookie }, body: payload })).status, 403)
  assert.equal((await status({ origin: 'https://example.org' })).status, 403)
  assert.equal((await status({ host: 'example.org' })).status, 421)
  assert.equal((await status({ 'x-forwarded-proto': 'http' })).status, 403)
  assert.equal((await status({ 'x-real-ip': 'unknown' })).status, 503)
  assert.equal((await post(info.cookie, payload, { 'content-type': 'text/plain' })).status, 415)
  for (const patch of [
    { model: 'alternative' }, { content: 'x'.repeat(24001) }, { content: 'https://example.org/' },
    { file: 'not allowed' }, { content: 'data:image/png;base64,abc' },
    { existingTasks: [{ id: 't', projectId: null, title: '不可发送', deadline: '2027-01-05' }] },
  ]) assert.equal((await post(info.cookie, JSON.stringify({ ...sample, ...patch }))).status, 400)
  assert.equal((await post(info.cookie, 'a'.repeat(100001))).status, 413)
  assert.equal((await post(info.cookie, ['a'.repeat(60000), 'b'.repeat(40001)])).status, 413)
  assert.equal(calls, 0)
  const result = await post(info.cookie)
  assert.equal(result.status, 200)
  assert.equal(result.json().result.standaloneTasks[0].title, '提交测试表')
  assert.equal(result.json().model, 'deepseek-v4-flash')
  assert.equal(sent.target, 'https://api.deepseek.com/chat/completions')
  assert.equal(sent.redirect, 'error')
  assert.equal(sent.body.model, 'deepseek-v4-flash')
  assert.equal(sent.body.thinking.type, 'disabled')
  assert.equal(sent.body.max_tokens, 6000)
  assert.equal(calls, 1)
  assert.equal((await status({ cookie: info.cookie })).json().remaining, 19)
  assert.equal((await status({ 'x-real-ip': '::ffff:192.0.2.10' })).json().remaining, 19)
  assert.equal((await status({ cookie: info.cookie, 'x-real-ip': '192.0.2.12' })).json().remaining, 19)
  const state = readFileSync(join(config.stateDir, 'quota.json'), 'utf8')
  assert.equal(state.includes(ip), false)
  assert.equal(state.includes(info.cookie), false)
  assert.equal(state.includes(sample.content), false)
  const budget = JSON.parse(readFileSync(join(config.stateDir, 'flash.json'), 'utf8'))
  assert.equal(budget.calls, 1)
  assert.equal(budget.settledCalls, 1)
  assert.equal(budget.settledMicroCny, 480)
})

test('session and IP each cap at 20, site caps at 80, China midnight resets only daily limits', t => {
  const config = setup(t)
  initializeOpenWindow(config)
  const file = join(config.stateDir, 'quota.json')
  let nowMs = startMs
  const run = (ip, cookie, consume = false) => checkQuota({ file, startMs, nowMs, ip, cookie, consume, issue: !cookie })
  for (let group = 1; group <= 4; group++) {
    const address = '192.0.2.' + group
    const cookie = run(address).newCookie
    for (let i = 1; i <= 20; i++) assert.equal(run(address, cookie, true).remaining, 20 - i)
    assert.equal(run(address).code, 'OPEN_DAILY_LIMIT')
    assert.equal(run('192.0.2.99', cookie, true).code, 'OPEN_DAILY_LIMIT')
  }
  assert.equal(run('192.0.2.99').code, 'OPEN_DAILY_LIMIT')
  nowMs = Date.parse('2026-12-30T23:59:59.999+08:00')
  assert.equal(run('192.0.2.99').code, 'OPEN_DAILY_LIMIT')
  nowMs++
  assert.equal(run('192.0.2.1').remaining, 20)
  nowMs = startMs + openWindowMs
  assert.equal(run(ip).code, 'OPEN_EXPIRED')
})

test('cloud closes at the original 30-day cutoff even on restart and SPA stays accessible', async t => {
  const config = setup(t)
  initializeOpenWindow(config)
  let time = startMs - 1
  const { call, post, status } = await startServer(t, config, { now: () => time })
  assert.equal((await status()).json().code, 'OPEN_NOT_STARTED')
  time = startMs + openWindowMs - 1
  const info = await status()
  assert.equal(info.json().configured, true)
  time++
  assert.equal((await status()).json().code, 'OPEN_EXPIRED')
  assert.equal((await post(info.cookie)).json().error, 'OPEN_EXPIRED')
  assert.equal((await call('/')).status, 200)
  const restart = await startServer(t, { ...config, startMs: time }, { now: () => time })
  assert.equal((await restart.status()).json().code, 'OPEN_STATE_UNAVAILABLE')
  assert.equal((await restart.call('/')).status, 200)
})

test('exclusive lock, missing state, and corrupted counters do not restore quota or disable the SPA', async t => {
  const config = setup(t)
  const { call, status } = await startServer(t, config)
  assert.equal((await status()).json().code, 'OPEN_STATE_UNAVAILABLE')
  initializeOpenWindow(config)
  assert.equal((await status()).json().configured, true)
  const lock = join(config.stateDir, 'quota.json.lock')
  writeFileSync(lock, '')
  assert.equal((await status()).json().code, 'OPEN_STATE_UNAVAILABLE')
  unlinkSync(lock)
  writeFileSync(join(config.stateDir, 'quota.json'), '{}')
  assert.equal((await status()).json().code, 'OPEN_STATE_UNAVAILABLE')
  assert.equal((await call('/')).status, 200)
})

test('no usage receipt leaves funds reserved and disables further model requests after restart', async t => {
  const config = setup(t)
  initializeOpenWindow(config)
  let calls = 0
  const { status, post } = await startServer(t, config, {
    fetcher: async () => { calls++; return simulatedReply(null) },
  })
  const { cookie } = await status()
  assert.equal((await post(cookie)).json().error, 'OPEN_PAUSED')
  const other = await startServer(t, config)
  assert.equal((await other.status()).json().code, 'OPEN_PAUSED')
  assert.equal((await post(cookie)).status, 503)
  assert.equal(calls, 1)
  const budget = JSON.parse(readFileSync(join(config.stateDir, 'flash.json'), 'utf8'))
  assert.equal(budget.paused, true)
  assert.equal(Object.keys(budget.pending).length, 1)
})

test('budget is shared across fresh sessions and every call must fit within 30 yuan', async t => {
  const config = setup(t)
  initializeOpenWindow(config)
  let time = startMs
  let calls = 0
  const { status, post, call } = await startServer(t, config, {
    now: () => time,
    fetcher: async () => {
      calls++
      return simulatedReply({ prompt_tokens: 1_048_576, completion_tokens: 6000 })
    },
  })
  const { cookie } = await status()
  for (let i = 0; i < 13; i++) {
    assert.equal((await post(cookie)).status, 200)
    time += 9_000
  }
  const result = await status({ 'x-real-ip': '192.0.2.99' })
  assert.equal(result.json().code, 'OPEN_BUDGET_LIMIT')
  assert.equal(result.json().configured, false)
  assert.equal((await post(cookie)).status, 429)
  assert.equal(calls, 13)
  assert.equal((await call('/')).status, 200)
  const ledger = JSON.parse(readFileSync(join(config.stateDir, 'flash.json'), 'utf8'))
  assert.equal(ledger.limitMicroCny, 30_000_000)
  assert.equal(ledger.settledMicroCny, 27_886_976)
})

test('a concurrent request cannot race a reservation, and busy clears on successful settlement', async t => {
  const config = setup(t)
  initializeOpenWindow(config)
  let finish
  let notify
  const pending = new Promise(resolve => { finish = resolve })
  const started = new Promise(resolve => { notify = resolve })
  let calls = 0
  const { status, post } = await startServer(t, config, { fetcher: async () => {
    calls++
    notify()
    await pending
    return simulatedReply()
  } })
  const { cookie } = await status()
  const first = post(cookie)
  try {
    await Promise.race([started, first])
    assert.equal((await status({ cookie })).json().code, 'OPEN_BUSY')
    assert.equal((await post(cookie)).json().error, 'OPEN_BUSY')
  } finally { finish() }
  assert.equal((await first).status, 200)
  assert.equal(calls, 1)
  assert.equal((await status({ cookie })).json().remaining, 19)
})

test('public state is isolated from static files, old pilots and missing or locked budgets', async t => {
  const config = setup(t)
  assert.throws(() => initializeOpenWindow({ ...config, stateDir: join(config.staticDir, 'test-open') }), /OPEN_STATE_PATH/)
  assert.throws(() => initializeOpenWindow({ ...config, stateDir: join(config.stateDir, 'student-affairs-pilot') }), /OPEN_STATE_PATH/)
  initializeOpenWindow(config)
  const { status, post, call } = await startServer(t, config)
  const { cookie } = await status()
  const file = join(config.stateDir, 'flash.json')
  writeFileSync(file + '.lock', '')
  assert.equal((await status()).json().code, 'OPEN_STATE_UNAVAILABLE')
  assert.equal((await post(cookie)).status, 503)
  unlinkSync(file + '.lock')
  assert.equal((await status({ cookie })).json().remaining, 20)
  unlinkSync(file)
  assert.equal((await status()).json().code, 'OPEN_STATE_UNAVAILABLE')
  assert.equal((await post(cookie)).status, 503)
  assert.equal((await call('/')).status, 200)
})
