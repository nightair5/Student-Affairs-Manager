import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { makePreview } from './swas-preview.mjs'

test('private preview requires loopback and origin, rejects workspace context and closes on missing budget', async t => {
  const selector = createServer().listen(0, '127.0.0.1')
  await once(selector, 'listening')
  const { port } = selector.address()
  await new Promise(resolve => selector.close(resolve))
  const origin = 'http://127.0.0.1:' + port
  const revision = 'a'.repeat(40)
  let calls = 0
  let canDispatch = true
  const budget = { summary: () => ({ canDispatch }), fetch: async () => {
    calls++
    return new Response(null, { status: 403 })
  } }
  const server = makePreview({ apiKey: 'test-key-for-worker-only', revision, port, budget }).listen(port, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const url = origin + '/api/deepseek'
  const headers = { origin, 'content-type': 'application/json' }
  const request = body => fetch(url + '/extract', { method: 'POST', headers, body: JSON.stringify(body) })
  assert.equal((await fetch(url + '/status')).status, 403)
  const status = await (await fetch(url + '/status', { headers })).json()
  assert.equal(status.preview, true)
  assert.equal(status.configured, true)
  assert.equal(status.revision, revision)
  const sample = { sourceType: 'text', content: '请于周五提交绘画作品。', referenceTime: new Date().toISOString() }
  assert.equal((await request({ ...sample, projectCandidates: [{}] })).status, 400)
  assert.equal((await request({ ...sample, content: 'x'.repeat(101000) })).status, 413)
  assert.equal((await fetch(url, { method: 'POST', headers })).status, 404)
  assert.equal((await fetch(url + '/extend-1600', { method: 'POST', headers })).status, 404)
  assert.equal(calls, 0)
  assert.equal((await request(sample)).status, 502)
  assert.equal(calls, 1)
  canDispatch = false
  assert.equal((await request(sample)).status, 503)
  assert.equal(calls, 1)
})
