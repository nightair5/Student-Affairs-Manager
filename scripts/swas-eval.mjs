import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { MODEL_GATEWAY_VERSION, RECOGNITION_PIPELINE_VERSION, RECOGNITION_RETRY_POLICY_VERSION } from '../cloudflare/model-gateway.mjs'
import { RECOGNITION_MODEL_NAME, RECOGNITION_PROMPT_VERSION, RECOGNITION_SCHEMA_VERSION } from '../cloudflare/recognition-prompt.mjs'
import { RECOGNITION_VALIDATOR_VERSION } from '../cloudflare/recognition-quality.mjs'
import { RECOGNITION_REPAIR_VERSION } from '../cloudflare/recognition-repair.mjs'
import { RECOGNITION_ROUTER_VERSION } from '../cloudflare/complexity-router.mjs'

export const datasets = {
  generalization: ['e2-generalization/development-freeze.json', 'recognitionGeneralizationDevelopmentDataset', 'recognitionGeneralizationDevelopmentMetadata', 108],
  golden: ['e2-a/dataset-freeze.json', 'recognitionGoldenDataset', 'recognitionGoldenDatasetMetadata', 110],
  holdout: ['e2-a/holdout-freeze.json', 'recognitionHoldoutDataset', 'recognitionHoldoutMetadata', 40],
}

export const versions = {
  model: RECOGNITION_MODEL_NAME, schemaVersion: RECOGNITION_SCHEMA_VERSION,
  promptVersion: RECOGNITION_PROMPT_VERSION, pipelineVersion: RECOGNITION_PIPELINE_VERSION,
  validatorVersion: RECOGNITION_VALIDATOR_VERSION, repairVersion: RECOGNITION_REPAIR_VERSION,
  routerVersion: RECOGNITION_ROUTER_VERSION, gatewayVersion: MODEL_GATEWAY_VERSION,
  retryPolicyVersion: RECOGNITION_RETRY_POLICY_VERSION,
}

// E2_GENERALIZATION_FINAL_REPORT.md §§ 1, 8, 10 and 12. These supplement, never replace, gates.ts.
const g8Requirements = [
  ['taskPrecision', 'min', 0.85], ['taskRecall', 'min', 0.85], ['timePointAccuracy', 'min', 0.80],
  ['eventAccuracy', 'min', 0.88], ['majorCorrectionRate', 'max', 0.30],
]

export function qualityDecision(metrics, evaluate, dataset, full, stopped = false) {
  const gate = evaluate(metrics)
  const g8 = dataset === 'generalization' ? g8Requirements.map(([metric, direction, threshold]) => {
    const actual = metrics[metric]
    return { metric, direction, threshold, actual, passed: direction === 'min' ? actual >= threshold : actual <= threshold }
  }) : []
  const complete = full && !stopped && metrics.sampleCount === datasets[dataset][3]
  const eligible = complete && metrics.provider === 'deepseek-production'
  const passed = eligible && gate.passed && g8.every(item => item.passed)
  return { complete, eligible, passed, scope: stopped ? 'STOPPED' : !full ? 'SMOKE' : !eligible ? 'LOCAL' : passed ? 'PASS' : 'FAIL', gate, g8 }
}

export function parsePreviewArgs(args, env = process.env) {
  const allowed = new Set(['provider', 'origin', 'endpoint', 'expected-prompt', 'transport', 'label', 'dataset', 'limit', 'case-ids', 'delay-ms', 'resume'])
  const options = Object.create(null)
  for (const arg of args) {
    const match = /^--([a-z-]+)=(.+)$/u.exec(arg)
    if (!match || !allowed.has(match[1]) || options[match[1]] !== undefined) throw new Error('Unsupported or duplicate SWAS evaluation argument')
    options[match[1]] = match[2]
  }
  const { provider, origin, endpoint, label, dataset, transport = 'fetch', resume = 'false' } = options
  if (env.CI || env.GITHUB_ACTIONS) throw new Error('Paid evaluation is disabled in CI')
  if (env.NODE_USE_ENV_PROXY === '1' || env.NODE_OPTIONS?.includes('--use-env-proxy') || process.execArgv.includes('--use-env-proxy')) {
    throw new Error('Disable environment proxy routing for the local SWAS tunnel')
  }
  if (provider !== 'deepseek-production' || transport !== 'fetch') throw new Error('SWAS evaluation requires the real provider and Node fetch')
  const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})$/u.exec(origin)?.[1]
  if (!port || Number(port) < 1024 || Number(port) > 65535 || endpoint !== origin + '/api/deepseek') {
    throw new Error('Explicit matching loopback SWAS origin and /api/deepseek endpoint required')
  }
  if (options['expected-prompt'] !== versions.promptVersion) throw new Error('Explicit current prompt version required')
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/u.test(label ?? '') || !Object.hasOwn(datasets, dataset)) throw new Error('Explicit new label and known dataset required')
  if (resume !== 'true' && resume !== 'false') throw new Error('Invalid resume setting')
  const ids = options['case-ids']?.split(',') ?? []
  if (new Set(ids).size !== ids.length || ids.some(id => !id.trim())) throw new Error('Case IDs must be unique')
  const limit = Number(options.limit ?? ids.length)
  const delayMs = Number(options['delay-ms'] ?? 8000)
  const total = datasets[dataset][3]
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > total || (ids.length && limit !== ids.length)) throw new Error('Explicit bounded case count required')
  if (dataset !== 'generalization' && (ids.length || limit !== total)) throw new Error('Partial or selected regression runs are not eligible')
  if (!Number.isSafeInteger(delayMs) || delayMs < 8000 || delayMs > 3600000) throw new Error('Use at least an 8 second interval')
  return { provider, origin, endpoint, label, dataset, transport, resume: resume === 'true', ids, limit, delayMs }
}

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export async function frozenSet(name) {
  const [file, , , count] = datasets[name]
  const metadata = JSON.parse(await readFile('docs/baselines/' + file, 'utf8'))
  if (metadata.sampleCount !== count || hash(await readFile(metadata.sourceFile)) !== metadata.sha256) throw new Error('Dataset freeze mismatch')
  return { version: metadata.datasetVersion, file: metadata.sourceFile, count, sha256: metadata.sha256 }
}

export async function candidateInfo(gateVersion) {
  const files = [
    'cloudflare/worker.mjs', 'cloudflare/model-gateway.mjs', 'cloudflare/recognition.mjs',
    'cloudflare/recognition-prompt.mjs', 'cloudflare/recognition-quality.mjs',
    'cloudflare/recognition-repair.mjs', 'cloudflare/complexity-router.mjs',
    'src/recognition/e2/gates.ts', 'src/recognition/e2/scoring.ts',
    'src/recognition/prompt.ts', 'src/recognition/schema.ts', 'package-lock.json',
    'scripts/run-recognition-e2.mjs', 'scripts/swas-eval.mjs',
  ]
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim()
  const revision = git('rev-parse', 'HEAD')
  if (!/^[a-f0-9]{40}$/u.test(revision) || git('status', '--porcelain', '--', ...files)) throw new Error('Commit candidate and evaluation sources before a paid run')
  const hashes = Object.fromEntries(await Promise.all(files.map(async file => [file, hash(await readFile(file))])))
  return { revision, versions, hashes, gateVersion, g8Requirements, nodeVersion: process.version, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }
}

export async function previewRequest(config, route, body, fetcher = globalThis.fetch) {
  const isStatus = route === 'status'
  if (!isStatus && route !== 'extract') throw new Error('Unsupported preview route')
  const response = await fetcher(config.endpoint + '/' + route, {
    method: isStatus ? 'GET' : 'POST',
    headers: { Accept: 'application/json', Origin: config.origin, ...(!isStatus && { 'Content-Type': 'application/json' }) },
    body: isStatus ? undefined : JSON.stringify(body),
    redirect: 'error', credentials: 'omit', cache: 'no-store',
    signal: AbortSignal.timeout(isStatus ? 15000 : 195000),
  })
  return { ok: response.ok, status: response.status, json: await response.json().catch(() => null) }
}

export async function checkPreview(config, revision, fetcher) {
  const { ok, json } = await previewRequest(config, 'status', undefined, fetcher)
  if (!ok || json?.configured !== true || json.preview !== true || json.revision !== revision
      || json.pipelineVersion !== versions.pipelineVersion || json.promptVersion !== versions.promptVersion || json.model !== versions.model) {
    throw new Error('SWAS preview not configured or candidate mismatch. No recognition sent.')
  }
}

export function checkExecution(payload) {
  const execution = payload?.execution
  if (payload?.model !== versions.model || payload.result?.promptVersion !== versions.promptVersion
      || payload.result?.modelName !== versions.model || payload.result?.schemaVersion !== versions.schemaVersion
      || execution?.provider !== 'deepseek' || Object.entries(versions).some(([k, v]) => execution[k] !== v)) {
    throw new Error('MODEL_OR_VERSION_DRIFT')
  }
  const operations = execution.operations
  if (!Array.isArray(operations) || operations.length !== (payload.repair?.attempted ? 2 : 1)
      || operations[0]?.ok !== true || operations.some((op, i) => op.provider !== 'deepseek' || op.model !== versions.model
        || op.operation !== (i ? 'repair' : 'recognize') || ![1, 2].includes(op.attempts))
      || execution.attempts !== operations.reduce((n, op) => n + op.attempts, 0)) throw new Error('UNEXPECTED_EXECUTION')
}

export async function runPreviewCase(config, fixture, { scoreRecognitionCase, parseRecognitionResult }, fetcher) {
  const { provider } = config
  const started = Date.now()
  const fail = (status, failureReason) => scoreRecognitionCase(fixture, provider, null, Date.now() - started, { status, failureReason })
  let response
  try {
    response = await previewRequest(config, 'extract', {
      sourceType: fixture.sourceType, sourceTitle: fixture.sourceTitle, content: fixture.rawText,
      referenceTime: fixture.referenceTime, timezone: fixture.timezone, projectCandidates: [], existingTasks: [],
    }, fetcher)
  } catch {
    return fail('request_failure', 'PREVIEW_TRANSPORT_FAILURE')
  }
  const payload = response.json
  if (!response.ok) {
    const reason = payload?.code ?? payload?.error
    const code = /^[A-Z0-9_]{1,60}$/u.test(reason ?? '') ? reason : 'REQUEST_FAILED'
    const invalid = ['INVALID_AI_RESPONSE', 'INVALID_RECOGNITION_RESULT', 'INVALID_AI_OUTPUT'].includes(code)
    return fail(invalid ? 'invalid_output' : 'request_failure', response.status + ' ' + code)
  }
  try {
    checkExecution(payload)
    const result = parseRecognitionResult(payload.result)
    const latencyMs = Date.now() - started
    const scored = scoreRecognitionCase(fixture, provider, result, latencyMs, { tokenUsage: payload.execution.tokenUsage ?? null, costUsd: null })
    let repair = payload.repair ?? null
    if (repair?.beforeResult) {
      const before = scoreRecognitionCase(fixture, provider, parseRecognitionResult(repair.beforeResult), latencyMs)
      repair = { ...repair, beforeScores: before.scores }
    }
    return { ...scored, execution: payload.execution, repair, route: payload.route ?? null }
  } catch (error) {
    return fail('invalid_output', ['MODEL_OR_VERSION_DRIFT', 'UNEXPECTED_EXECUTION'].includes(error.message) ? error.message : 'INVALID_RECOGNITION_RESULT')
  }
}

async function optionalRead(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new Error('Unreadable evaluation checkpoint. Refusing to resend.')
  }
}

export async function writeJson(file, data) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  await rename(tmp, file)
}

// One claim per billable request. A crash between dispatch and durable receipt never authorizes a resend.
export async function openBatch(config, candidate, freeze, cases, root = process.cwd()) {
  const { dataset, label, resume, endpoint, origin, transport, provider, delayMs, limit } = config
  const rootDir = await realpath(root)
  let base = rootDir
  for (const part of ['.evaluation-cache', 'swas', label]) {
    base = path.join(base, part)
    await mkdir(base, { recursive: true })
    if (await realpath(base) !== base) throw new Error('Evaluation cache path is redirected')
  }
  const identity = { format: 1, candidate, label, provider, origin, endpoint, transport, delayMs }
  const identityHash = hash(JSON.stringify(identity))
  const prerequisites = []
  for (const name of Object.keys(datasets)) {
    if (name === dataset) break
    const prior = await optionalRead(path.join(base, name, 'summary.json'))
    if (prior?.run?.identityHash !== identityHash || !prior.decision?.passed || prior.metrics?.sampleCount !== datasets[name][3]) {
      throw new Error('Missing matching full pass for ' + name)
    }
    prerequisites.push({ dataset: name, summarySha256: hash(JSON.stringify(prior)) })
  }
  const directory = path.join(base, dataset)
  await mkdir(directory, { recursive: true })
  if (await realpath(directory) !== directory) throw new Error('Evaluation directory is redirected')
  const manifest = { ...identity, identityHash, dataset, freeze, limit, selectionSha256: hash(JSON.stringify(cases)), prerequisites }
  const manifestHash = hash(JSON.stringify(manifest))
  const manifestPath = path.join(directory, 'manifest.json')
  const prior = await optionalRead(manifestPath)
  if (prior && (!resume || hash(JSON.stringify(prior)) !== manifestHash)) throw new Error('Label already used or candidate changed')
  if (!prior) await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  const stateFile = path.join(directory, 'checkpoint.json')
  const existing = await optionalRead(stateFile)
  if (existing && (!prior || existing.manifestHash !== manifestHash || !Array.isArray(existing.results)
      || hash(JSON.stringify(existing.results)) !== existing.resultsSha256
      || existing.results.some((item, index) => !cases[index] || item.caseId !== cases[index].id || item.provider !== provider))) {
    throw new Error('Corrupt or foreign progress. Refusing to resend.')
  }
  const results = existing?.results ?? []
  const startedAt = existing?.startedAt ?? new Date().toISOString()
  let lastCompletedAt = existing?.lastCompletedAt
  return {
    directory, identityHash, manifestHash, results, startedAt,
    async claim(index, preflight) {
      if (index !== results.length || index >= limit || results.some(item => item.status !== 'ok')) throw new Error('Blocked or incomplete prior execution')
      if (lastCompletedAt) await sleep(Math.max(0, Date.parse(lastCompletedAt) + delayMs - Date.now()))
      await preflight()
      await writeFile(path.join(directory, 'request-' + index + '.json'), JSON.stringify({ manifestHash, index, dispatchedAt: new Date().toISOString() }), { flag: 'wx', mode: 0o600 })
    },
    async save(item) {
      if (cases[results.length]?.id !== item.caseId || item.provider !== provider) throw new Error('Unexpected evaluation record')
      results.push(item)
      lastCompletedAt = new Date().toISOString()
      await writeJson(stateFile, { manifestHash, startedAt, lastCompletedAt, results, resultsSha256: hash(JSON.stringify(results)) })
    },
  }
}
