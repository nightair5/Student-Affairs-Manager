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
