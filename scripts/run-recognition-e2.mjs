import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { createServer } from 'vite'
import {
  candidateInfo, checkExecution, checkPreview, datasets, frozenSet, openBatch,
  parsePreviewArgs, qualityDecision, runPreviewCase, stopReason, versions, writeJson,
} from './swas-eval.mjs'

const ROOT = process.cwd()

function option(name, fallback = '') {
  const prefix = `--${name}=`
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length) ?? fallback
}

function percent(value) {
  return `${(value * 100).toFixed(2)}%`
}

function milliseconds(value) {
  return `${Math.round(value)} ms`
}

async function readCheckpoint(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return []
  }
}

function renderMarkdown(run, metrics, groupMetrics) {
  const token = metrics.tokenUsage
    ? `${metrics.tokenUsage.input} input / ${metrics.tokenUsage.output} output`
    : 'NOT OBSERVABLE：接口未对每个 operation 回传完整 usage'
  const cost = metrics.costUsd === null ? 'NOT OBSERVABLE：缺少可归属的 Token usage' : `$${metrics.costUsd.toFixed(6)}`
  const rows = [
    ['Project Decision Accuracy', percent(metrics.projectDecisionAccuracy)],
    ['Milestone Precision', percent(metrics.milestonePrecision)],
    ['Milestone Recall', percent(metrics.milestoneRecall)],
    ['Task Precision', percent(metrics.taskPrecision)],
    ['Task Recall', percent(metrics.taskRecall)],
    ['Material Precision', percent(metrics.materialPrecision)],
    ['Material Recall', percent(metrics.materialRecall)],
    ['TimePoint Precision', percent(metrics.timePointPrecision)],
    ['TimePoint Recall', percent(metrics.timePointRecall)],
    ['TimePoint Type Accuracy', percent(metrics.timePointTypeAccuracy)],
    ['TimePoint Value Accuracy', percent(metrics.timePointValueAccuracy)],
    ['TimePoint Accuracy', percent(metrics.timePointAccuracy)],
    ['Event Accuracy', percent(metrics.eventAccuracy)],
    ['Evidence Coverage', percent(metrics.evidenceCoverage)],
    ['Evidence Validity', percent(metrics.evidenceValidity)],
    ['Ambiguity Precision', percent(metrics.ambiguityPrecision)],
    ['Ambiguity Recall', percent(metrics.ambiguityRecall)],
    ['Duplicate Rate', percent(metrics.duplicateRate)],
    ['Over-fragmentation Rate', percent(metrics.overFragmentationRate)],
    ['Major Correction Rate', percent(metrics.majorCorrectionRate)],
    ['Severe Error Rate', percent(metrics.severeErrorRate)],
    ['Invalid Output Rate', percent(metrics.invalidOutputRate)],
    ['Request Failure Rate', percent(metrics.requestFailureRate)],
    ['Repair Trigger Rate', percent(metrics.repairTriggerRate)],
    ['Repair Applied Rate', metrics.repairAppliedRate === null ? 'NOT OBSERVABLE' : percent(metrics.repairAppliedRate)],
    ['Repair Success Rate', metrics.repairSuccessRate === null ? 'NOT OBSERVABLE' : percent(metrics.repairSuccessRate)],
    ['Repair Harm Rate', metrics.repairHarmRate === null ? 'NOT OBSERVABLE' : percent(metrics.repairHarmRate)],
    ['Repair Latency Mean', metrics.repairLatencyMs === null ? 'NOT OBSERVABLE' : `${metrics.repairLatencyMs.mean.toFixed(0)} ms`],
    ['Repair Latency P95', metrics.repairLatencyMs === null ? 'NOT OBSERVABLE' : `${metrics.repairLatencyMs.p95.toFixed(0)} ms`],
    ['Retry Rate', percent(metrics.retryRate)],
    ['Latency Mean', milliseconds(metrics.latencyMs.mean)],
    ['Latency P50', milliseconds(metrics.latencyMs.p50)],
    ['Latency P95', milliseconds(metrics.latencyMs.p95)],
    ['Token Usage', token],
    ['Cost', cost],
  ]
  return `# E2 Recognition Evaluation — ${run.label} / ${metrics.provider}\n\n` +
    `- Run ID: \`${run.runId}\`\n` +
    `- Dataset: \`${run.datasetVersion}\` (${metrics.sampleCount} samples)\n` +
    `- Observed Prompt: \`${run.observedPromptVersions.join(', ') || 'NOT OBSERVED'}\`\n` +
    `- Model: \`${run.modelName}\`\n` +
    `- Local recognition source SHA-256: \`${run.promptSourceSha256}\`\n` +
    `- Started: ${run.startedAt}\n` +
    `- Completed: ${run.completedAt}\n` +
    `- Completed cases: ${metrics.completedCount}/${metrics.sampleCount}\n\n` +
    `## Metrics\n\n| Metric | Result |\n| --- | ---: |\n${rows.map(([name, value]) => `| ${name} | ${value} |`).join('\n')}\n\n` +
    `## Group breakdown\n\n| Group | Project | Task P | Task R | Material R | Time | Event | Evidence | Major correction | Severe |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |\n${Object.entries(groupMetrics).map(([group, value]) => `| ${group} | ${percent(value.projectDecisionAccuracy)} | ${percent(value.taskPrecision)} | ${percent(value.taskRecall)} | ${percent(value.materialRecall)} | ${percent(value.timePointAccuracy)} | ${percent(value.eventAccuracy)} | ${percent(value.evidenceCoverage)} | ${percent(value.majorCorrectionRate)} | ${percent(value.severeErrorRate)} |`).join('\n')}\n\n` +
    `## Complexity profile\n\n| Route | Cases | Latency mean | P50 | P95 | Input tokens | Output tokens |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: |\n${Object.entries(metrics.complexityProfiles).map(([level, value]) => `| ${level} | ${value.sampleCount} | ${milliseconds(value.latencyMs.mean)} | ${milliseconds(value.latencyMs.p50)} | ${milliseconds(value.latencyMs.p95)} | ${value.tokenUsage?.input ?? 'NOT OBSERVABLE'} | ${value.tokenUsage?.output ?? 'NOT OBSERVABLE'} |`).join('\n')}\n\n` +
    `## Operation tokens\n\n| Operation | Input | Output |\n| --- | ---: | ---: |\n${Object.entries(metrics.operationTokenUsage).map(([operation, value]) => `| ${operation} | ${value?.input ?? 'NOT OBSERVABLE'} | ${value?.output ?? 'NOT OBSERVABLE'} |`).join('\n')}\n\n` +
    `## Error taxonomy\n\n| Category | Count |\n| --- | ---: |\n${metrics.errorTaxonomy.map((item) => `| ${item.category} | ${item.count} |`).join('\n') || '| none | 0 |'}\n\n` +
    `Per-case failure categories and reasons are stored in the sibling failures JSON. Raw model outputs remain in the ignored local checkpoint and are not committed.\n`
}

function localOptions() {
  const dataset = option('dataset', 'golden')
  const label = option('label', 'baseline')
  const limit = Number(option('limit', '0'))
  const ids = option('case-ids').split(',').filter(Boolean)
  const delayMs = Number(option('delay-ms', '0'))
  if (!Object.hasOwn(datasets, dataset) || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/u.test(label)
    || !Number.isSafeInteger(limit) || limit < 0 || !Number.isSafeInteger(delayMs) || delayMs < 0
    || new Set(ids).size !== ids.length) throw new Error('Invalid local evaluation options')
  return { provider: 'local-fallback', dataset, label, limit, ids, delayMs, resume: option('resume') === 'true' }
}

function aggregate(items, provider, aggregateRecognitionMetrics) {
  const summarize = (rows) => ({
    ...aggregateRecognitionMetrics(provider, rows),
    statusCounts: Object.fromEntries(['ok', 'invalid_output', 'request_failure'].map(status => [
      status, rows.filter(item => item.status === status).length,
    ])),
  })
  const metrics = summarize(items)
  const groupMetrics = Object.fromEntries([...new Set(items.map(item => item.group))].map(group => [
    group, summarize(items.filter(item => item.group === group)),
  ]))
  return { metrics, groupMetrics }
}

async function main() {
  const provider = option('provider', 'local-fallback')
  if (!['local-fallback', 'deepseek-production'].includes(provider)) throw new Error('Unsupported provider')
  const paid = provider === 'deepseek-production'
  const config = paid ? parsePreviewArgs(process.argv.slice(2)) : localOptions()
  const { dataset: datasetName, label, limit, ids, delayMs } = config
  const freeze = await frozenSet(datasetName)
  const vite = await createServer({ root: ROOT, appType: 'custom', configFile: false, envFile: false, logLevel: 'error',
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  try {
    const [, dataKey, metaKey] = datasets[datasetName]
    const [set, scoring, schema, prompt, gates] = await Promise.all([
      vite.ssrLoadModule('/' + freeze.file),
      vite.ssrLoadModule('/src/recognition/e2/scoring.ts'),
      vite.ssrLoadModule('/src/recognition/schema.ts'),
      vite.ssrLoadModule('/src/recognition/prompt.ts'),
      vite.ssrLoadModule('/src/recognition/e2/gates.ts'),
    ])
    const fullDataset = set[dataKey]
    if (fullDataset.length !== freeze.count || set[metaKey].datasetVersion !== freeze.version
        || new Set(fullDataset.map(row => row.id)).size !== freeze.count) throw new Error('Dataset version or size mismatch')
    if (prompt.RECOGNITION_PROMPT_VERSION !== versions.promptVersion || prompt.RECOGNITION_MODEL_NAME !== versions.model) throw new Error('Client and server versions differ')
    const selected = ids.length ? ids.map(id => fullDataset.find(row => row.id === id)) : fullDataset
    const dataset = limit ? selected.slice(0, limit) : selected
    if (dataset.some(row => !row)) throw new Error('Unknown case ID')
    const full = !ids.length && dataset.length === freeze.count
    const cacheDir = path.join(ROOT, '.evaluation-cache')
    const checkpointFile = path.join(cacheDir, `${provider}-${datasetName}-${label}.json`)
    const candidate = paid ? await candidateInfo(gates.E2_GATE_VERSION) : null
    const batch = paid ? await openBatch(config, candidate, freeze, dataset) : null
    const pipeline = paid ? null : await vite.ssrLoadModule('/src/recognition/pipeline.ts')
    const previous = !paid && config.resume ? await readCheckpoint(checkpointFile) : []
    const previousById = new Map(previous.filter(item => item.provider === provider).map(item => [item.caseId, item]))
    const results = batch?.results ?? []
    const startedAt = batch?.startedAt ?? new Date().toISOString()
    await mkdir(cacheDir, { recursive: true })
    let reason = paid ? stopReason(datasetName, results, candidate.revision, config.paired) : null
    for (let index = results.length; !reason && index < dataset.length; index++) {
      const fixture = dataset[index]
      let scored
      if (paid) {
        const audit = await batch.claim(index, () => checkPreview(config, candidate.revision))
        scored = await runPreviewCase(config, fixture, { ...scoring, ...schema }, undefined, audit)
        await batch.save(scored)
        reason = stopReason(datasetName, results, candidate.revision, config.paired)
        const progress = aggregate(results, provider, scoring.aggregateRecognitionMetrics)
        await writeJson(path.join(batch.directory, 'progress.json'), {
          manifestHash: batch.manifestHash, plannedCount: dataset.length, processedCount: results.length,
          lastCaseStatus: scored.status, stopped: Boolean(reason), stopReason: reason, ...progress,
        })
      } else {
        const started = Date.now()
        const previousResult = previousById.get(fixture.id)
        const result = previousResult?.result ?? pipeline.buildLocalRecognition({
          sourceType: fixture.sourceType, sourceTitle: fixture.sourceTitle, content: fixture.rawText,
          referenceTime: new Date(fixture.referenceTime), timezone: fixture.timezone, projects: [], tasks: [],
        })
        scored = scoring.scoreRecognitionCase(fixture, provider, result, previousResult?.latencyMs ?? Date.now() - started)
        results.push(scored)
        await writeJson(checkpointFile, results)
      }
      console.log(`[${index + 1}/${dataset.length}] ${fixture.group} ${scored.status} ${scored.latencyMs}ms failures=${scored.failures.length}`)
      if (!paid && delayMs > 0 && index < dataset.length - 1) await sleep(delayMs)
    }
    const { metrics, groupMetrics } = aggregate(results, provider, scoring.aggregateRecognitionMetrics)
    const decision = qualityDecision(metrics, gates.evaluateE2QualityGate, datasetName, full, Boolean(reason))
    if (config.paired) {
      decision.formalStopReason = stopReason(datasetName, results, candidate.revision)
      decision.regressionPassed = decision.passed && !decision.formalStopReason
      decision.eligible = decision.passed = false
      decision.scope = 'PAIRED_REGRESSION'
    }
    const completedAt = new Date().toISOString()
    const run = {
      runId: `${provider}-${datasetName}-${label}`, provider, label, datasetName, datasetVersion: freeze.version,
      plannedCount: dataset.length, localPromptVersion: versions.promptVersion,
      expectedPromptVersion: paid ? versions.promptVersion : null,
      observedPromptVersions: [...new Set(results.flatMap(item => item.result?.promptVersion ? [item.result.promptVersion] : []))],
      modelName: paid ? versions.model : 'local-rules',
      promptSourceSha256: createHash('sha256').update(await readFile('cloudflare/recognition-prompt.mjs')).digest('hex'),
      startedAt, completedAt, endpoint: config.endpoint ?? null, transport: config.transport ?? null,
      candidate, identityHash: batch?.identityHash ?? null, manifestHash: batch?.manifestHash ?? null,
      recordedAttempts: paid && results.every(item => item.execution) ? results.reduce((n, item) => n + item.execution.attempts, 0) : null,
      tokenAndCostObservation: metrics.tokenUsage ? 'Reported execution metadata only. Cost NOT OBSERVABLE.' : 'NOT OBSERVABLE',
    }
    const summary = { run, metrics, groupMetrics, decision, stopReason: reason }
    if (config.paired) {
      run.resultsSha256 = createHash('sha256').update(JSON.stringify(results)).digest('hex')
      const attempts = results.map(row => row.execution?.attempts ?? row.invalidResponse?.delta?.calls)
      run.recordedAttempts = attempts.every(Number.isSafeInteger) ? attempts.reduce((sum, n) => sum + n, 0) : null
    }
    const target = batch?.directory ?? option('write-dir')
    if (target) {
      await mkdir(target, { recursive: true })
      const stem = paid ? '' : `${datasetName}-${label}-local-fallback-`
      const failures = results.filter(item => item.failures.length > 0).map(item => ({
        caseId: item.caseId, group: item.group, status: item.status, latencyMs: item.latencyMs,
        failures: item.failures, execution: item.execution ?? null, route: item.route ?? null,
        invalidResponse: item.invalidResponse ?? null,
      }))
      await writeJson(path.join(target, stem + 'failures.json'), { run, failures })
      await writeFile(path.join(target, stem + 'baseline.md'), renderMarkdown(run, metrics, groupMetrics) +
        `\nEvaluation scope: ${decision.scope}. Full E2, blind evaluation and browser acceptance are separate.\n`, 'utf8')
      await writeJson(path.join(target, stem + 'summary.json'), summary)
    }
    console.log(JSON.stringify(summary, null, 2))
    if (paid && (reason || (full ? !(decision.regressionPassed ?? decision.passed) : results.some(item => item.status !== 'ok')))) process.exitCode = 2
  } finally {
    await vite.close()
  }
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
