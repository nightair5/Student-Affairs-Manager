import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { createWorker, validateExtractionRequest } from '../cloudflare/worker.mjs'
import { RECOGNITION_PROMPT_VERSION, RECOGNITION_MODEL_NAME } from '../cloudflare/recognition-prompt.mjs'
import { RECOGNITION_PIPELINE_VERSION } from '../cloudflare/model-gateway.mjs'
import { createBoundedFlashFetch } from './flash-ledger.mjs'

// Evaluation runs use a loopback-only process, separate port and ledger.
// No access to pilot sessions, files, web fetching, knowledge or static hosting.
export function makePreview({ apiKey, revision, budget, port, fetcher = budget.fetch }) {
  if (!/^[a-f0-9]{40}$/u.test(revision) || !Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('INVALID_PREVIEW_CONFIG')
  const origin = 'http://127.0.0.1:' + port
  const worker = createWorker({ fetcher })
  return createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    const reply = (code, data) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
      res.end(JSON.stringify(data))
    }
    try {
      if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.host !== '127.0.0.1:' + port ||
          req.headers.origin !== origin || req.headers['sec-fetch-site'] === 'cross-site') return reply(403, { error: 'ISOLATED_PREVIEW' })
      const state = budget.summary()
      const configured = Boolean(apiKey?.trim()?.length >= 20 && state.canDispatch)
      if (req.method === 'GET' && req.url === '/api/deepseek/status') {
        return reply(200, {
          preview: true, extractionOnly: true, revision, configured, model: RECOGNITION_MODEL_NAME,
          pipelineVersion: RECOGNITION_PIPELINE_VERSION, promptVersion: RECOGNITION_PROMPT_VERSION,
          code: configured ? 'READY' : 'DEEPSEEK_NOT_CONFIGURED', budget: state,
        })
      }
      if (req.method !== 'POST' || req.url !== '/api/deepseek/extract') return reply(404, { error: 'PREVIEW_ROUTE' })
      if (!configured) return reply(503, { error: 'DEEPSEEK_NOT_CONFIGURED' })
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(415, { error: 'EXPECTED_JSON' })
      const chunks = []
      let bytes = 0
      for await (const part of req) {
        bytes += part.length
        if (bytes > 100_000) return reply(413, { error: 'BODY_LIMIT' })
        chunks.push(part)
      }
      const raw = Buffer.concat(chunks).toString('utf8')
      let body
      try { body = JSON.parse(raw) } catch { return reply(400, { error: 'INVALID_JSON' }) }
      if (validateExtractionRequest(body) || body.existingTasks?.length || body.projectCandidates?.length) {
        return reply(400, { error: 'INVALID_PREVIEW_BODY' })
      }
      const result = await worker.fetch(new Request(origin + req.url, {
        method: 'POST', headers: { origin, 'content-type': 'application/json', 'cf-connecting-ip': '127.0.0.1' }, body: raw,
      }), { DEEPSEEK_API_KEY: apiKey })
      reply(result.status, await result.json())
    } catch { reply(503, { error: 'PREVIEW_CLOSED' }) }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { SAM_EVAL_LEDGER: file, SAM_EVAL_REVISION: revision, SAM_EVAL_PORT: rawPort } = process.env
  if (!file || !/^\/var\/lib\/sa-e2-acceptance-[a-z0-9-]+\/ledger\.json$/u.test(file)) throw new Error('PREVIEW_LEDGER_REQUIRED')
  const port = Number(rawPort)
  const command = process.argv[2]
  if (['extend-1300', 'extend-1600', 'extend-1800', 'extend-2000'].includes(command)) {
    const { extendEvaluationLimit, extendEvaluationLimitTo1600, extendEvaluationLimitTo1800, extendEvaluationLimitTo2000 } = await import('./extend-evaluation.mjs')
    const extend = command === 'extend-2000' ? extendEvaluationLimitTo2000
      : command === 'extend-1800' ? extendEvaluationLimitTo1800
        : command === 'extend-1600' ? extendEvaluationLimitTo1600 : extendEvaluationLimit
    console.log(JSON.stringify(extend(file)))
  } else {
    const budget = createBoundedFlashFetch({ file, maxCalls: 2000, limitMicroCny: 30_000_000, initialize: command === 'init' })
    if (command === 'serve') {
      budget.summary()
      makePreview({ apiKey: process.env.DEEPSEEK_API_KEY, revision, port, budget }).listen(port, '127.0.0.1')
    } else if (command === 'init' || command === 'summary') {
      console.log(JSON.stringify(budget.summary()))
    } else throw new Error('EXPECTED_INIT_SERVE_OR_SUMMARY')
  }
}
