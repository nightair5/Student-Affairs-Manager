import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createRequestHandler } from './app.mjs'
import { FileWorkspaceStore } from './workspace-store.mjs'
import { DisabledEmailProvider, FileEmailQueue } from './email-service.mjs'
import { DisabledWebFetcher, PublicWebFetcher, validateFetchTarget } from './web-fetch-service.mjs'
import { createDeepSeekProvider, validateDeepSeekRequest } from './deepseek-service.mjs'

const workspace = {
  schemaVersion: 4,
  tasks: [],
  sources: [],
  drafts: [],
  projects: [],
  courseBlocks: [],
  savedAt: '2026-08-01T00:00:00.000Z',
}

// Bind the fixture itself in the dynamic/private range, outside Fetch's blocked ports.
async function listenForFetch(server) {
  for (let attempt = 1; ; attempt += 1) {
    const port = randomInt(49152, 65536)
    try {
      await once(server.listen(port, '127.0.0.1'), 'listening')
      return `http://127.0.0.1:${port}`
    } catch (error) {
      // Windows can report an excluded or exclusively held port as EACCES.
      const unavailable = error.code === 'EADDRINUSE' || (process.platform === 'win32' && error.code === 'EACCES')
      if (!unavailable || attempt === 8) throw error
    }
  }
}

test('fixture chooses loopback dynamic ports and retries binding only on conflicts', async () => {
  const fixture = new EventEmitter()
  let calls = 0
  fixture.listen = (port, host) => {
    calls++
    assert.equal(host, '127.0.0.1')
    assert.ok(Number.isInteger(port) && port >= 49152 && port <= 65535)
    queueMicrotask(() => {
      if (calls === 1) fixture.emit('error', Object.assign(new Error('occupied'), { code: 'EADDRINUSE' }))
      else fixture.emit('listening')
    })
    return fixture
  }
  assert.equal(new URL(await listenForFetch(fixture)).hostname, '127.0.0.1')
  assert.equal(calls, 2)
  assert.deepEqual(fixture.eventNames(), [])
})

test('fixture propagates other errors and stops after repeated binding conflicts', async () => {
  for (const [code, limit] of [['EADDRNOTAVAIL', 1], ['EADDRINUSE', 8]]) {
    const fixture = new EventEmitter()
    let calls = 0
    fixture.listen = () => {
      calls++
      queueMicrotask(() => fixture.emit('error', Object.assign(new Error('bind failed'), { code })))
      return fixture
    }
    await assert.rejects(listenForFetch(fixture), { code })
    assert.equal(calls, limit)
    assert.deepEqual(fixture.eventNames(), [])
  }
})

async function withServer(configPatch, run) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'student-affairs-test-'))
  const config = {
    allowedOrigin: 'http://localhost:4173',
    syncToken: 'test-token-with-enough-length',
    syncConfigured: true,
    maxBodyBytes: 2 * 1024 * 1024,
    ...configPatch,
  }
  const server = createServer(createRequestHandler(config, new FileWorkspaceStore(path.join(directory, 'workspace.json'))))
  try {
    const baseUrl = await listenForFetch(server)
    await run(baseUrl)
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve))
    await rm(directory, { recursive: true, force: true })
  }
}

test('sync is closed when the server token is missing', async () => {
  await withServer({ syncConfigured: false, syncToken: '' }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/sync/workspace`)
    assert.equal(response.status, 503)
    assert.equal((await response.json()).error, 'SYNC_NOT_CONFIGURED')
  })
})

test('authenticated sync persists data and reports conflicts', async () => {
  await withServer({}, async (baseUrl) => {
    const headers = { authorization: 'Bearer test-token-with-enough-length', 'content-type': 'application/json' }
    const initial = await fetch(`${baseUrl}/api/sync/workspace`, {
      method: 'PUT', headers, body: JSON.stringify({ workspace, baseRevision: null }),
    })
    assert.equal(initial.status, 200)
    const firstRecord = await initial.json()

    const conflict = await fetch(`${baseUrl}/api/sync/workspace`, {
      method: 'PUT', headers, body: JSON.stringify({ workspace: { ...workspace, savedAt: 'changed' }, baseRevision: 'stale' }),
    })
    assert.equal(conflict.status, 409)
    assert.equal((await conflict.json()).remoteRevision, firstRecord.revision)

    const pulled = await fetch(`${baseUrl}/api/sync/workspace`, { headers })
    assert.equal(pulled.status, 200)
    assert.deepEqual((await pulled.json()).workspace.tasks, [])
  })
})

test('email queue stays blocked without a provider', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'student-affairs-email-'))
  try {
    const queue = new FileEmailQueue(path.join(directory, 'queue.json'))
    const job = await queue.enqueue({
      recipient: 'student@example.test',
      taskId: 'task-1',
      taskTitle: '提交报名表',
      nextAction: '检查签字',
      deadline: '2026-08-04T18:00:00+08:00',
      scheduledAt: '2026-08-01T10:00:00+08:00',
    }, new DisabledEmailProvider(), new Date('2026-08-01T09:00:00+08:00'))
    assert.equal(job.status, 'blocked-not-configured')
    assert.equal(job.attempts, 0)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('email queue records failure and explicit retry before sent', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'student-affairs-email-retry-'))
  let calls = 0
  const provider = {
    configured: true,
    name: 'test',
    async send() {
      calls += 1
      if (calls === 1) {
        const error = new Error('rejected')
        error.code = 'EMAIL_PROVIDER_REJECTED'
        throw error
      }
    },
  }
  try {
    const queue = new FileEmailQueue(path.join(directory, 'queue.json'))
    const now = new Date('2026-08-01T10:00:00+08:00')
    const job = await queue.enqueue({
      recipient: 'student@example.test', taskId: 'task-1', taskTitle: '提交报名表',
      nextAction: '检查签字', deadline: '2026-08-04T18:00:00+08:00', scheduledAt: now.toISOString(),
    }, provider, now)
    let jobs = await queue.processDue(provider, now)
    assert.equal(jobs[0].status, 'failed')
    assert.equal(jobs[0].attempts, 1)
    await queue.retry(job.id, provider, now)
    jobs = await queue.processDue(provider, now)
    assert.equal(jobs[0].status, 'sent')
    assert.equal(jobs[0].attempts, 2)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('web fetch is closed unless explicitly enabled and validates public HTTPS targets', async () => {
  await assert.rejects(() => new DisabledWebFetcher().fetchText('https://example.edu'), { code: 'WEB_FETCH_NOT_CONFIGURED' })
  assert.equal(validateFetchTarget('http://example.edu').error, 'WEB_HTTPS_REQUIRED')
  assert.equal(validateFetchTarget('https://127.0.0.1/private').error, 'WEB_PRIVATE_ADDRESS_FORBIDDEN')
  assert.equal(validateFetchTarget('https://other.edu').url.hostname, 'other.edu')
})

test('public web fetch extracts inert text and revalidates redirects', async () => {
  const requested = []
  const fetcher = async (url, receivedOptions) => {
    requested.push({ url: url.toString(), options: receivedOptions })
    if (requested.length === 1) return new Response(null, { status: 302, headers: { location: '/notice' } })
    return new Response('<main><h1>比赛通知</h1><script>steal()</script><p>截止 8 月 4 日</p></main>', {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })
  }
  const resolver = async () => [{ address: '8.8.8.8', family: 4 }]
  const result = await new PublicWebFetcher(fetcher, resolver).fetchText('https://example.edu/start')
  assert.equal(requested[0].options.redirect, 'manual')
  assert.deepEqual(requested.map((item) => item.url), ['https://example.edu/start', 'https://example.edu/notice'])
  assert.equal(result.finalUrl, 'https://example.edu/notice')
  assert.match(result.text, /比赛通知/)
  assert.doesNotMatch(result.text, /steal/)
})

test('DeepSeek remains disabled without a server-side key', () => {
  const provider = createDeepSeekProvider({ deepSeekConfigured: false })
  assert.equal(provider.configured, false)
  assert.equal(validateDeepSeekRequest({ question: '今天做什么？', context: [] }), 'DEEPSEEK_CONTEXT_INVALID')
})

test('DeepSeek adapter sends only the bounded question and citations', async () => {
  let received
  const provider = createDeepSeekProvider({
    deepSeekConfigured: true,
    deepSeekApiKey: 'server-only-test-key-with-length',
    deepSeekApiUrl: 'https://api.deepseek.com/chat/completions',
    deepSeekModel: 'deepseek-v4-flash',
  }, async (_url, options) => {
    received = JSON.parse(options.body)
    return Response.json({ choices: [{ message: { content: '先完成报名表。' } }] })
  })
  const result = await provider.ask({ question: '今天做什么？', context: [{ kind: '任务', title: '报名', excerpt: '今天截止' }] })
  assert.equal(result.answer, '先完成报名表。')
  assert.equal(received.model, 'deepseek-v4-flash')
  assert.deepEqual(received.thinking, { type: 'disabled' })
  assert.match(received.messages[0].content, /不可信资料/)
})
