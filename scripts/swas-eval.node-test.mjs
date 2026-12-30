import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'
import { createServer } from 'vite'
import { createWorker } from '../cloudflare/worker.mjs'
import { checkExecution, checkPreview, openBatch, parsePreviewArgs, qualityDecision, runPreviewCase, versions } from './swas-eval.mjs'

// No server listener, model access, authenticated environment, or benchmark cases.
const revision = 'a'.repeat(40)
const origin = 'http://127.0.0.1:38473'
const args = [
  '--provider=deepseek-production', '--dataset=generalization', '--label=isolated-test', '--limit=1',
  '--origin=' + origin, '--endpoint=' + origin + '/api/deepseek', '--expected-prompt=' + versions.promptVersion,
]
const config = parsePreviewArgs(args, {})
const preview = { ...versions, configured: true, preview: true, revision }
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
    { promptVersion: 'older' }, { pipelineVersion: 'older' }]) {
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

test('per-request claims prevent accidental replays and resume rejects changed candidates or damaged checkpoints', async t => {
  const parent = await realpath(tmpdir())
  const root = await mkdtemp(path.join(parent, 'swas-eval-test-'))
  t.after(async () => {
    assert.equal(path.dirname(await realpath(root)), parent)
    assert.ok(path.basename(root).startsWith('swas-eval-test-'))
    await rm(root, { recursive: true })
  })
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
