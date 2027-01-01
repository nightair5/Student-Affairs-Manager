import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'
import { createServer } from 'vite'
import { createWorker } from '../cloudflare/worker.mjs'
import { checkExecution, checkPreview, openBatch, parsePreviewArgs, qualityDecision, runPreviewCase, stopReason, versions } from './swas-eval.mjs'

// No server listener, model access, authenticated environment, or benchmark cases.
const revision = 'a'.repeat(40)
const origin = 'http://127.0.0.1:38473'
const args = [
  '--provider=deepseek-production', '--dataset=generalization', '--label=isolated-test', '--limit=1',
  '--origin=' + origin, '--endpoint=' + origin + '/api/deepseek', '--expected-prompt=' + versions.promptVersion,
]
const config = parsePreviewArgs(args, {})
const budget = { calls: 1, settledCalls: 1, inputTokens: 10, outputTokens: 3, settledMicroCny: 44, reservedMicroCny: 0, paused: false, canDispatch: true }
const settledBudget = { ...budget, calls: 2, settledCalls: 2, inputTokens: 27, outputTokens: 11, settledMicroCny: 142 }
const preview = { ...versions, configured: true, preview: true, extractionOnly: true, revision, budget }
const fixture = {
  id: 'synthetic-only', group: 'information_only', sourceType: 'text', sourceTitle: '测试',
  rawText: '展厅照明维护已完成，无需操作。', referenceTime: '2026-12-30T09:00:00+08:00', timezone: 'Asia/Shanghai',
  expected: {
    project: { decisions: ['standalone_task'], titleAliases: [], required: false },
    milestones: [], tasks: [], materials: [], timePoints: [], events: [], evidence: [], ambiguities: [], forbidden: [],
  },
}
let vite, scoring, evaluate, thresholds
before(async () => {
  vite = await createServer({ configFile: false, envFile: false, server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  const { evaluateE2QualityGate, e2QualityThresholds } = await vite.ssrLoadModule('/src/recognition/e2/gates.ts')
  evaluate = evaluateE2QualityGate
  thresholds = e2QualityThresholds
  scoring = {
    ...await vite.ssrLoadModule('/src/recognition/e2/scoring.ts'),
    ...await vite.ssrLoadModule('/src/recognition/schema.ts'),
  }
})
after(async () => { await vite?.close() })

test('requires a bounded explicit loopback run, rejects unsafe defaults, redirection and CI', () => {
  const edit = changes => args.map(arg => {
    const name = arg.split('=')[0].slice(2)
    return name in changes ? '--' + name + '=' + changes[name] : arg
  })
  for (const host of ['https://student-affairs.site', 'http://localhost:3000', 'http://127.0.0.1:80', 'http://127.0.0.1:70000', origin + '@example.org']) {
    assert.throws(() => parsePreviewArgs(edit({ origin: host, endpoint: host + '/api/deepseek' }), {}))
  }
  for (const changes of [{ endpoint: origin + '/api/deepseek?debug' }, { dataset: 'blind' }, { dataset: 'golden' },
    { label: '../escape' }, { 'expected-prompt': 'older' }, { limit: 'NaN' }, { limit: '0' }, { limit: '109' }]) {
    assert.throws(() => parsePreviewArgs(edit(changes), {}))
  }
  for (const extra of ['--limit=2', '--retry-invalid=true', '--transport=curl', '--write-dir=docs', '--delay-ms=7999']) {
    assert.throws(() => parsePreviewArgs([...args, extra], {}))
  }
  for (const name of ['origin', 'endpoint', 'expected-prompt', 'limit', 'label', 'dataset']) {
    assert.throws(() => parsePreviewArgs(args.filter(x => !x.startsWith('--' + name + '=')), {}))
  }
  for (const env of [{ CI: 'true' }, { GITHUB_ACTIONS: '1' }, { NODE_USE_ENV_PROXY: '1' }]) {
    assert.throws(() => parsePreviewArgs(args, env))
  }
  assert.equal(parsePreviewArgs(edit({ dataset: 'golden', limit: 110 }), {}).limit, 110)
  assert.equal(parsePreviewArgs(edit({ dataset: 'holdout', limit: 40 }), {}).limit, 40)
})

test('checks isolation, configuration and exact revision before dispatch', async () => {
  for (const delta of [{ preview: false }, { configured: false }, { revision: 'changed' }, { model: 'other' },
    { promptVersion: 'older' }, { pipelineVersion: 'older' }, { extractionOnly: false }, { budget: null },
    { budget: { ...budget, paused: true } }, { budget: { ...budget, settledCalls: 0 } }]) {
    await assert.rejects(checkPreview(config, revision, async () => Response.json({ ...preview, ...delta })))
  }
  await checkPreview(config, revision, async (url, opts) => {
    assert.equal(url, origin + '/api/deepseek/status')
    assert.equal(opts.headers.Origin, origin)
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.credentials, 'omit')
    return Response.json(preview)
  })
})

test('mock upstream exercises the actual Worker metadata, parser and scoring without sending labels', async () => {
  let upstreamCount = 0
  const worker = createWorker({ fetcher: async () => {
    upstreamCount++
    const data = { schemaVersion: '2.0', sourceSummary: { notificationType: 'information_only', requiresAction: false, summary: fixture.rawText } }
    return Response.json({ choices: [{ message: { content: JSON.stringify(data) } }], usage: { prompt_tokens: 17, completion_tokens: 8 } })
  } })
  let sent
  let payload
  const item = await runPreviewCase(config, fixture, scoring, async (url, opts) => {
    sent = { url, body: JSON.parse(opts.body), redirect: opts.redirect }
    const response = await worker.fetch(new Request(url, opts), { DEEPSEEK_API_KEY: 'test-key-for-worker-only' })
    payload = await response.clone().json()
    return response
  })
  assert.equal(sent.url, config.endpoint + '/extract')
  assert.equal(sent.redirect, 'error')
  assert.deepEqual(Object.keys(sent.body).sort(), ['content', 'existingTasks', 'projectCandidates', 'referenceTime', 'sourceTitle', 'sourceType', 'timezone'])
  assert.equal(item.status, 'ok')
  assert.equal(item.execution.attempts, upstreamCount)
  assert.equal(item.tokenUsage.input, upstreamCount * 17)
  assert.equal(item.costUsd, null)
  for (const change of [{ provider: 'mock' }, { pipelineVersion: 'old' }, { operations: [] }, { attempts: 8 }]) {
    assert.throws(() => checkExecution({ ...payload, execution: { ...payload.execution, ...change } }))
  }
})

test('reports transport and semantic failure independently and never retries a request', async () => {
  for (const [failure, expected] of [
    [() => { throw new Error('test connection failure') }, 'request_failure'],
    [() => Response.json({ code: 'RATE_LIMITED' }, { status: 429 }), 'request_failure'],
    [() => Response.json({ code: 'INVALID_AI_RESPONSE' }, { status: 502 }), 'invalid_output'],
    [() => Response.json({ result: null }), 'invalid_output'],
  ]) {
    let attempts = 0
    const item = await runPreviewCase(config, fixture, scoring, async () => { attempts++; return failure() })
    assert.equal(item.status, expected)
    assert.equal(attempts, 1)
  }
})

async function invalidCase({ options = config, status = 502, error = 'INVALID_AI_RESPONSE', diagnostic = 'OUTPUT_JSON',
  state = { ...preview, budget: settledBudget }, audit = { revision, before: budget }, sample = fixture } = {}) {
  const requests = []
  const item = await runPreviewCase(options, sample, scoring, async (url, opts) => {
    requests.push([opts.method, url])
    if (opts.method === 'GET') return Response.json(state)
    return Response.json({ error, diagnostic, requestId: 'test-123', message: 'do not retain this' }, { status })
  }, audit)
  return { item, requests }
}

test('one settled development 502 is retained as a severe failure with no extract retry', async () => {
  const { item, requests } = await invalidCase()
  assert.deepEqual(requests, [['POST', config.endpoint + '/extract'], ['GET', config.endpoint + '/status']])
  assert.equal(item.status, 'invalid_output')
  assert.equal(item.invalidResponse.diagnostic, 'OUTPUT_JSON')
  assert.equal(item.invalidResponse.requestId, 'test-123')
  assert.equal(JSON.stringify(item).includes('do not retain this'), false)
  assert.deepEqual(item.invalidResponse.delta, { calls: 1, input: 17, output: 8, upperBoundMicroCny: 98 })
  assert.equal(item.execution, null)
  assert.equal(item.tokenUsage, null)
  const metrics = scoring.aggregateRecognitionMetrics(config.provider, [item])
  assert.equal(metrics.sampleCount, 1)
  assert.equal(metrics.completedCount, 0)
  assert.equal(metrics.invalidOutputRate, 1)
  assert.equal(metrics.requestFailureRate, 0)
  assert.equal(metrics.severeErrorRate, 1)
  assert.equal(metrics.majorCorrectionRate, 1)
  assert.equal(metrics.tokenUsage, null)
  assert.equal(stopReason(config.dataset, [item], revision), null)
  assert.equal(stopReason(config.dataset, [item, { status: 'ok' }, item], revision), null)
  assert.equal(stopReason(config.dataset, [item, item], revision), 'CONSECUTIVE_INVALID_OUTPUT')
  assert.ok(stopReason(config.dataset, [item], 'b'.repeat(40)))
  assert.ok(stopReason('golden', [item], revision))
  assert.ok(stopReason('holdout', [item], revision))
  item.invalidResponse.delta.input++
  assert.ok(stopReason(config.dataset, [item], revision))
})

test('unsettled, ambiguous, conflicting and non-development failures remain terminal', async () => {
  for (const change of [{ paused: true }, { canDispatch: false }, { reservedMicroCny: 1 }, { settledCalls: 1 },
    { calls: 3, settledCalls: 3 }, { inputTokens: 10, settledMicroCny: 108 }, { outputTokens: 3, settledMicroCny: 78 },
    { settledMicroCny: 141 }, { calls: 1, settledCalls: 1 }]) {
    const { item } = await invalidCase({ state: { ...preview, budget: { ...settledBudget, ...change } } })
    assert.ok(stopReason(config.dataset, [item], revision))
  }
  for (const change of [{ status: 503 }, { error: 'INVALID_AI_OUTPUT' }, { error: 'RATE_LIMITED' },
    { options: { ...config, dataset: 'golden' } }, { options: { ...config, dataset: 'holdout' } }]) {
    const { item, requests } = await invalidCase(change)
    assert.equal(requests.length, 1)
    assert.ok(stopReason(config.dataset, [item], revision))
  }
  for (const change of [{ revision: 'old' }, { pipelineVersion: 'old' }, { promptVersion: 'old' }, { model: 'other' }]) {
    const { item } = await invalidCase({ state: { ...preview, ...change, budget: settledBudget } })
    assert.ok(stopReason(config.dataset, [item], revision))
  }
  assert.equal((await invalidCase({ diagnostic: 'do not record' })).item.invalidResponse.diagnostic, null)
})

test('full E2 and G8 are conjunctive, smoke tests, interrupted runs and fallback cannot yield approval', () => {
  const metrics = Object.fromEntries(Object.entries(thresholds).map(([key, { direction }]) => [key, direction === 'min' ? 1 : 0]))
  Object.assign(metrics, { provider: config.provider, sampleCount: 108 })
  const gate = (changes, full = true, stopped = false) => qualityDecision({ ...metrics, ...changes }, evaluate, 'generalization', full, stopped)
  assert.equal(gate({}).passed, true)
  assert.equal(gate({}).gate.checks.length, 13)
  for (const change of [{ taskRecall: 0.83 }, { timePointAccuracy: 0.77 }, { eventAccuracy: 0.87 }, { majorCorrectionRate: 0.32 }]) {
    assert.equal(gate(change).gate.passed, true)
    assert.equal(gate(change).passed, false)
  }
  for (const change of [{ provider: 'local-fallback' }, { sampleCount: 1 }, { taskPrecision: 0.84 }, { severeErrorRate: 0.03 }]) {
    assert.equal(gate(change).passed, false)
  }
  assert.equal(gate({}, false).passed, false)
  assert.equal(gate({}, true, true).passed, false)
})

async function tempRoot(t) {
  const parent = await realpath(tmpdir())
  const root = await mkdtemp(path.join(parent, 'swas-eval-test-'))
  t.after(async () => {
    assert.equal(path.dirname(await realpath(root)), parent)
    assert.ok(path.basename(root).startsWith('swas-eval-test-'))
    await rm(root, { recursive: true })
  })
  return root
}

test('resume preserves the start interval, skips the recorded failure and blocks two consecutive failures', async t => {
  const root = await tempRoot(t)
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-30T00:00:00Z') })
  const cases = [fixture, { ...fixture, id: 'second' }, { ...fixture, id: 'third' }]
  const resume = () => openBatch({ ...config, resume: true, limit: 3 }, { revision }, { version: 'test' }, cases, root)
  const state = await resume()
  const audit = await state.claim(0, async () => budget)
  await assert.rejects(state.claim(0, async () => budget), /Blocked/)
  t.mock.timers.tick(7999)
  await state.save((await invalidCase({ audit })).item)
  const next = await resume()
  assert.equal(next.results[0].status, 'invalid_output')
  await assert.rejects(next.claim(0, async () => budget), /Blocked/)
  t.mock.timers.tick(1)
  const nextAudit = await next.claim(1, async () => settledBudget)
  const stateAfter = { ...preview, budget: { ...budget, calls: 3, settledCalls: 3, inputTokens: 44, outputTokens: 19, settledMicroCny: 240 } }
  await next.save((await invalidCase({ audit: nextAudit, sample: cases[1], state: stateAfter })).item)
  assert.equal(Date.parse(next.results[1].dispatchedAt) - Date.parse(next.results[0].dispatchedAt), 8000)
  const stopped = await resume()
  assert.equal(stopReason(config.dataset, stopped.results, revision), 'CONSECUTIVE_INVALID_OUTPUT')
  await assert.rejects(stopped.claim(2, async () => stateAfter.budget), /Blocked/)
})

test('per-request claims prevent accidental replays and resume rejects changed candidates or damaged checkpoints', async t => {
  const root = await tempRoot(t)
  const resume = (options = {}, sha = revision, sample = fixture) =>
    openBatch({ ...config, resume: true, ...options }, { revision: sha }, { version: 'test' }, [sample], root)
  const state = await resume()
  await assert.rejects(resume({ dataset: 'golden' }), /Missing matching/)
  await assert.rejects(resume({ dataset: 'holdout' }), /Missing matching/)
  await assert.rejects(resume({ resume: false }), /Label already used/)
  await assert.rejects(resume({}, 'b'.repeat(40)), /candidate changed/)
  await assert.rejects(resume({}, revision, { ...fixture, rawText: 'changed' }), /candidate changed/)
  await assert.rejects(state.claim(0, async () => { throw new Error('not configured') }), /not configured/)
  await state.claim(0, async () => {})
  const concurrent = await resume()
  await assert.rejects(concurrent.claim(0, async () => {}), { code: 'EEXIST' })
  await state.save({ provider: config.provider, caseId: fixture.id, status: 'request_failure' })
  const next = await resume()
  assert.equal(next.results[0].status, 'request_failure')
  await assert.rejects(next.claim(0, async () => {}), /Blocked/)
  const file = path.join(state.directory, 'checkpoint.json')
  const record = JSON.parse(await readFile(file, 'utf8'))
  record.results[0].status = 'ok'
  await writeFile(file, JSON.stringify(record))
  await assert.rejects(resume(), /Corrupt/)
  await writeFile(file, '{')
  await assert.rejects(resume(), /Unreadable/)
})

test('the SWAS client only accepts preflight below both approved limits', async () => {
  const status = calls => checkPreview(config, revision, async () =>
    Response.json({ ...preview, budget: { ...budget, calls, settledCalls: calls } }))
  assert.equal((await status(1299)).calls, 1299)
  for (const calls of [1300, 1301, 1599, 1600, 1601, 1799]) assert.equal((await status(calls)).calls, calls)
  for (const calls of [1800, 1801, 1999]) assert.equal((await status(calls)).calls, calls)
  await assert.rejects(status(2000))
  await assert.rejects(status(2001))
  await assert.rejects(checkPreview(config, revision, async () => Response.json({
    ...preview, budget: { ...budget, inputTokens: 15_000_000, outputTokens: 0, settledMicroCny: 30_000_000 },
  })))
})

test('paired measurements use all rows, reject a skipped set and cannot satisfy formal prerequisites', async t => {
  const root = await tempRoot(t)
  const pair = (dataset, limit) => parsePreviewArgs([
    ...args.filter(x => !/^--(?:dataset|limit)=/u.test(x)),
    '--dataset=' + dataset, '--limit=' + limit, '--scope=paired-regression', '--resume=true',
  ], {})
  assert.throws(() => pair('generalization', 108))
  assert.throws(() => pair('holdout', 39))
  const start = (dataset, limit, paired = true) => openBatch({ ...pair(dataset, limit), paired }, { revision },
    { version: 'test', count: limit }, Array.from({ length: limit }, (_, i) => ({ ...fixture, id: String(i) })), root)
  await assert.rejects(start('holdout', 40), /Missing matching/)
  const batch = await start('golden', 110)
  assert.ok(batch.directory.includes(path.sep + 'paired-regression' + path.sep))
  await assert.rejects(start('golden', 110, false), /Missing matching/)
  const { item, requests } = await invalidCase({ options: pair('golden', 110), sample: { ...fixture, id: '0' } })
  assert.equal(requests.length, 2)
  assert.equal(item.status, 'invalid_output')
  assert.ok(stopReason('golden', [item], revision))
  assert.equal(stopReason('golden', [item], revision, true), null)
  assert.ok(stopReason('holdout', [item, item], revision, true))
  assert.ok(stopReason('golden', [{ ...item, invalidResponse: null }], revision, true))
  assert.ok(stopReason('holdout', [{ status: 'request_failure' }], revision, true))
  await batch.claim(0, async () => budget)
  await batch.save(item)
  const resumed = await start('golden', 110)
  assert.equal(resumed.results.length, 1)
  await assert.rejects(resumed.claim(0, async () => budget), /Blocked/)
  await assert.rejects(start('holdout', 40), /Missing matching/)
})

test('a complete paired measurement preserves a miss and never opens formal holdout', async t => {
  const root = await tempRoot(t)
  const open = (dataset, limit, paired = true) => openBatch({ ...config, paired, dataset, limit, resume: true },
    { revision }, { version: 'test', count: limit }, Array.from({ length: limit }, (_, i) => ({ id: String(i) })), root)
  const golden = await open('golden', 110)
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-01T00:00:00Z') })
  for (let i = 0; i < 110; i++) {
    await golden.claim(i, async () => budget)
    await golden.save({ caseId: String(i), status: 'ok', provider: config.provider })
    t.mock.timers.tick(8000)
  }
  const file = path.join(golden.directory, 'checkpoint.json')
  const { resultsSha256 } = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(path.join(golden.directory, 'summary.json'), JSON.stringify({
    run: { identityHash: golden.identityHash, manifestHash: golden.manifestHash, resultsSha256 },
    decision: { passed: false, eligible: false, regressionPassed: false, complete: true, scope: 'PAIRED_REGRESSION' },
    metrics: { sampleCount: 110 },
  }))
  assert.equal((await open('holdout', 40)).identityHash, golden.identityHash)
  await assert.rejects(open('holdout', 40, false), /Missing matching/)
  await writeFile(file, '{}')
  await assert.rejects(open('holdout', 40), /Incomplete paired/)
})
