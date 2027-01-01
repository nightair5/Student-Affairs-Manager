import { extendEvaluationLimit, extendEvaluationLimitTo1600, extendEvaluationLimitTo1800, extendEvaluationLimitTo2000 } from './extend-evaluation.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createBoundedFlashFetch } from './flash-ledger.mjs'

const url = 'https://api.deepseek.com/chat/completions'
const init = { method: 'POST', body: JSON.stringify({ model: 'deepseek-v4-flash', thinking: { type: 'disabled' },
  response_format: { type: 'json_object' }, max_tokens: 6000, messages: [{ role: 'system', content: 'check' }, { role: 'user', content: 'PRIVATE_FIXTURE' }] }) }
const mock = async () => Response.json({ usage: { prompt_tokens: 40, completion_tokens: 10 } })
function setup(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sa-ledger-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const options = { file: join(dir, 'ledger.json'), maxCalls: 2, limitMicroCny: 30_000_000, fetcher: mock, ...overrides }
  return { options, adapter: createBoundedFlashFetch({ ...options, initialize: true }) }
}
test('exact model, matching API, shared call limit, peak reserve and no stored text', async t => {
  const { options, adapter } = setup(t)
  assert.equal((await adapter.fetch('https://example.invalid/', init)).status, 403)
  assert.equal((await adapter.fetch(url, { ...init, body: init.body.replace('flash', 'pro') })).status, 403)
  assert.equal((await adapter.fetch(url, init)).status, 200)
  const other = createBoundedFlashFetch(options)
  assert.equal((await other.fetch(url, init)).status, 200)
  assert.equal((await adapter.fetch(url, init)).status, 403)
  assert.equal(adapter.summary().settledMicroCny, 320)
  assert.equal(adapter.summary().calls, 2)
  assert.ok(!readFileSync(options.file, 'utf8').includes('PRIVATE_FIXTURE'))
  assert.throws(() => createBoundedFlashFetch({ ...options, initialize: true }))
  assert.throws(() => createBoundedFlashFetch({ ...options, maxCalls: 99 }).summary())
})
test('budget refuses a request before dispatch if full preauthorization cannot be covered', async t => {
  const { adapter } = setup(t, { limitMicroCny: 2_145_151 })
  assert.equal((await adapter.fetch(url, init)).status, 403)
  assert.equal(adapter.summary().calls, 0)
})
test('unknown send status is held and never retried, even across a restart', async t => {
  for (const fetcher of [async () => Response.json({}), async () => { throw new Error('timeout') }]) {
    const { options, adapter } = setup(t, { fetcher })
    assert.equal((await adapter.fetch(url, init)).status, 403)
    assert.equal((await createBoundedFlashFetch(options).fetch(url, init)).status, 403)
    assert.equal(adapter.summary().calls, 1)
    assert.equal(adapter.summary().paused, true)
    assert.equal(adapter.summary().reservedMicroCny, 2_145_152)
  }
})
test('lock contention, invalid and missing files cannot authorize spending', async t => {
  const { adapter, options } = setup(t)
  writeFileSync(options.file + '.lock', '')
  assert.equal((await adapter.fetch(url, init)).status, 403)
  assert.equal(adapter.summary().calls, 0)
  rmSync(options.file + '.lock')
  writeFileSync(options.file, '{}')
  assert.equal((await adapter.fetch(url, init)).status, 403)
  rmSync(options.file)
  assert.equal((await adapter.fetch(url, init)).status, 403)
})
test('concurrent reservations cannot cross the hard cap', async t => {
  const { adapter } = setup(t, { maxCalls: 1 })
  const results = await Promise.all([adapter.fetch(url, init), adapter.fetch(url, init)])
  assert.deepEqual(results.map(r => r.status), [200, 403])
  assert.equal(adapter.summary().settledCalls, 1)
})

test('the authorized one-time extension preserves the old account and rejects extra calls', async t => {
  const { options } = setup(t, { maxCalls: 1200 })
  const snapshot = { ...JSON.parse(readFileSync(options.file)), calls: 965, settledCalls: 965,
    inputTokens: 3432908, outputTokens: 888225, settledMicroCny: 13971616 }
  const save = value => writeFileSync(options.file, JSON.stringify(value))
  for (const delta of [{ calls: 964, settledCalls: 964 }, { paused: true }, { limitMicroCny: 31_000_000 },
    { calls: 966, pending: { unresolved: 2_145_152 } }]) {
    save({ ...snapshot, ...delta })
    assert.throws(() => extendEvaluationLimit(options.file))
    assert.deepEqual(JSON.parse(readFileSync(options.file)), { ...snapshot, ...delta })
  }
  save(snapshot)
  writeFileSync(options.file + '.lock', '')
  assert.throws(() => extendEvaluationLimit(options.file))
  rmSync(options.file + '.lock')
  assert.equal(extendEvaluationLimit(options.file).calls, 965)
  assert.deepEqual(JSON.parse(readFileSync(options.file + '.before-1300')), snapshot)
  const extended = { ...snapshot, maxCalls: 1300 }
  assert.deepEqual(JSON.parse(readFileSync(options.file)), extended)
  assert.throws(() => extendEvaluationLimit(options.file))
  assert.throws(() => createBoundedFlashFetch(options).summary())
  save({ ...extended, calls: 1299, settledCalls: 1299 })
  const budget = createBoundedFlashFetch({ ...options, maxCalls: 1300 })
  assert.equal((await budget.fetch(url, init)).status, 200)
  assert.equal((await budget.fetch(url, init)).status, 403)
  assert.equal(budget.summary().calls, 1300)
  assert.equal(budget.summary().settledMicroCny, snapshot.settledMicroCny + 160)
})

test('1800 attempts preserve the exact 1589-call checkpoint, price ceiling and pending protection', async t => {
  const { options, adapter } = setup(t, { maxCalls: 1600 })
  const previous = { ...JSON.parse(readFileSync(options.file)), calls: 1589, settledCalls: 1589,
    inputTokens: 5891710, outputTokens: 1454510, settledMicroCny: 23419500 }
  const save = state => writeFileSync(options.file, JSON.stringify(state))
  const extend = () => extendEvaluationLimitTo1800(options.file)
  for (const delta of [{ paused: true }, { maxCalls: 1300 }, { limitMicroCny: 31_000_000 },
    { calls: 1590, settledCalls: 1590 }, { calls: 1590, pending: { outstanding: 2_145_152 } },
    { inputTokens: 5891714, outputTokens: 1454509 }]) {
    save({ ...previous, ...delta })
    assert.throws(extend)
    assert.deepEqual(JSON.parse(readFileSync(options.file)), { ...previous, ...delta })
  }
  save(previous)
  const before = adapter.summary()
  const backup = options.file + '.before-1800'
  for (const file of [backup, options.file + '.lock']) {
    writeFileSync(file, 'existing')
    assert.throws(extend, { code: 'EEXIST' })
    assert.equal(readFileSync(file, 'utf8'), 'existing')
    rmSync(file)
  }
  assert.deepEqual(extend(), before)
  const extended = { ...previous, maxCalls: 1800 }
  assert.deepEqual(JSON.parse(readFileSync(options.file)), extended)
  assert.deepEqual(JSON.parse(readFileSync(backup)), previous)
  assert.throws(extend)
  const budget = createBoundedFlashFetch({ ...options, maxCalls: 1800 })
  save({ ...extended, inputTokens: 14_000_000, outputTokens: 0, settledMicroCny: 28_000_000 })
  assert.equal((await budget.fetch(url, init)).status, 403)
  save({ ...extended, calls: 1799, settledCalls: 1799 })
  assert.equal((await budget.fetch(url, init)).status, 200)
  assert.equal((await budget.fetch(url, init)).status, 403)
  assert.equal(budget.summary().calls, 1800)
})

test('2000 attempts retain every receipt and the 30 CNY ceiling under the original lock', async t => {
  const { options } = setup(t, { maxCalls: 1800 })
  const before = { ...JSON.parse(readFileSync(options.file)), calls: 1765, settledCalls: 1765,
    inputTokens: 6619999, outputTokens: 1603106, settledMicroCny: 26064846 }
  const save = x => writeFileSync(options.file, JSON.stringify(x))
  const extend = () => extendEvaluationLimitTo2000(options.file)
  for (const delta of [{ paused: true }, { calls: 1766, pending: { inFlight: 2_145_152 } },
    { limitMicroCny: 31_000_000 }, { inputTokens: 6620003, outputTokens: 1603105 }]) {
    save({ ...before, ...delta })
    assert.throws(extend)
    assert.deepEqual(JSON.parse(readFileSync(options.file)), { ...before, ...delta })
  }
  save(before)
  assert.equal(extend().calls, 1765)
  assert.deepEqual(JSON.parse(readFileSync(options.file + '.before-2000')), before)
  assert.deepEqual(JSON.parse(readFileSync(options.file)), { ...before, maxCalls: 2000 })
  assert.throws(extend)
  const budget = createBoundedFlashFetch({ ...options, maxCalls: 2000 })
  save({ ...before, maxCalls: 2000, calls: 1999, settledCalls: 1999 })
  assert.equal((await budget.fetch(url, init)).status, 200)
  assert.equal((await budget.fetch(url, init)).status, 403)
})

test('only bounded night evaluations can reserve at off-peak prices and settle at peak', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-01T19:59:59+08:00') })
  const { adapter, options } = setup(t, { maxCalls: 2000 })
  const state = { ...JSON.parse(readFileSync(options.file)), calls: 1900, settledCalls: 1900,
    inputTokens: 14000000, settledMicroCny: 28_000_000 }
  const save = x => writeFileSync(options.file, JSON.stringify(x))
  save(state)
  assert.equal(adapter.summary().canDispatch, false)
  t.mock.timers.tick(1000)
  assert.equal(adapter.summary().canDispatch, true)
  for (const v of ['字'.repeat(23000), ' '.repeat(66000)]) {
    assert.equal((await adapter.fetch(url, { ...init, body: init.body.replace('check', v) })).status, 403)
  }
  assert.equal(adapter.summary().calls, 1900)
  assert.equal((await adapter.fetch(url, init)).status, 200)
  assert.equal(adapter.summary().settledMicroCny, 28_000_160)
  save({ ...state, inputTokens: 14463713, settledMicroCny: 28_927_426 })
  assert.equal((await adapter.fetch(url, init)).status, 403)
  save(state)
  const interrupted = createBoundedFlashFetch({ ...options, fetcher: async () => Response.json({}) })
  assert.equal((await interrupted.fetch(url, init)).status, 403)
  t.mock.timers.tick(10 * 3600 * 1000)
  assert.equal(adapter.summary().reservedMicroCny, 1_072_576)
  assert.equal(adapter.summary().canDispatch, false)
  save(state)
  assert.equal(adapter.summary().canDispatch, false)
})

test('1600 attempts require the exact 1270-call checkpoint, one lock and a fresh backup', async t => {
  const { options, adapter } = setup(t, { maxCalls: 1300 })
  const snapshot = { ...JSON.parse(readFileSync(options.file)), calls: 1270, settledCalls: 1270,
    inputTokens: 4596663, outputTokens: 1170344, settledMicroCny: 18556078 }
  const save = value => writeFileSync(options.file, JSON.stringify(value))
  const extend = () => extendEvaluationLimitTo1600(options.file)
  for (const delta of [{ maxCalls: 1200 }, { limitMicroCny: 31_000_000 }, { calls: 1269, settledCalls: 1269 },
    { calls: 1271, pending: { outstanding: 2_145_152 } }, { paused: true }, { settledMicroCny: 18556076 },
    { inputTokens: 4596667, outputTokens: 1170343 }]) {
    const prior = { ...snapshot, ...delta }
    save(prior)
    assert.throws(extend)
    assert.deepEqual(JSON.parse(readFileSync(options.file)), prior)
  }
  save(snapshot)
  const before = adapter.summary()
  const backup = options.file + '.before-1600'
  writeFileSync(options.file + '.before-1300', 'earlier checkpoint')
  for (const file of [options.file + '.lock', backup]) {
    writeFileSync(file, 'existing')
    assert.throws(extend, { code: 'EEXIST' })
    assert.equal(readFileSync(file, 'utf8'), 'existing')
    assert.deepEqual(JSON.parse(readFileSync(options.file)), snapshot)
    rmSync(file)
  }
  assert.deepEqual(extend(), before)
  const extended = { ...snapshot, maxCalls: 1600 }
  assert.deepEqual(JSON.parse(readFileSync(options.file)), extended)
  assert.deepEqual(JSON.parse(readFileSync(backup)), snapshot)
  assert.equal(readFileSync(options.file + '.before-1300', 'utf8'), 'earlier checkpoint')
  assert.throws(extend)
  assert.throws(() => adapter.summary())
  assert.deepEqual(JSON.parse(readFileSync(options.file)), extended)

  const budget = createBoundedFlashFetch({ ...options, maxCalls: 1600 })
  save({ ...extended, inputTokens: 14_000_000, outputTokens: 0, settledMicroCny: 28_000_000 })
  assert.equal((await budget.fetch(url, init)).status, 403)
  assert.equal(budget.summary().calls, 1270)
  save({ ...extended, calls: 1599, settledCalls: 1599 })
  assert.equal((await budget.fetch(url, init)).status, 200)
  assert.equal((await budget.fetch(url, init)).status, 403)
  assert.equal(budget.summary().calls, 1600)
  assert.equal(budget.summary().settledMicroCny, snapshot.settledMicroCny + 160)
})
