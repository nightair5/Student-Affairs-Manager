import { closeSync, constants, copyFileSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createBoundedFlashFetch } from './flash-ledger.mjs'

// Only the reconciled checkpoints are authorized. The CLI takes no
// caller-provided totals or limits and there is no network route.
export function extendEvaluationLimit(file) {
  return applyExtension(file, 1200, 1300, {
    calls: 965, inputTokens: 3432908, outputTokens: 888225, settledMicroCny: 13971616,
  })
}

export function extendEvaluationLimitTo1600(file) {
  return applyExtension(file, 1300, 1600, {
    calls: 1270, inputTokens: 4596663, outputTokens: 1170344, settledMicroCny: 18556078,
  })
}

export function extendEvaluationLimitTo1800(file) {
  return applyExtension(file, 1600, 1800, {
    calls: 1589, inputTokens: 5891710, outputTokens: 1454510, settledMicroCny: 23419500,
  })
}

export function extendEvaluationLimitTo2000(file) {
  return applyExtension(file, 1800, 2000, {
    calls: 1765, inputTokens: 6619999, outputTokens: 1603106, settledMicroCny: 26064846,
  })
}

function applyExtension(file, oldLimit, maxCalls, checkpoint) {
  const previous = { file, maxCalls: oldLimit, limitMicroCny: 30_000_000 }
  const lock = file + '.lock'
  const handle = openSync(lock, 'wx', 0o600)
  try {
    const original = createBoundedFlashFetch(previous).summary()
    if (original.paused || original.reservedMicroCny || original.settledCalls !== original.calls
        || Object.entries(checkpoint).some(([key, expected]) => original[key] !== expected)) {
      throw new Error('UNRECONCILED_EVALUATION')
    }
    const state = JSON.parse(readFileSync(file, 'utf8'))
    const temp = file + '.' + randomUUID() + '.tmp'
    const out = openSync(temp, 'wx', 0o600)
    const next = { ...previous, maxCalls }
    try {
      try {
        writeFileSync(out, JSON.stringify({ ...state, maxCalls }))
        fsyncSync(out)
      } finally { closeSync(out) }
      if (JSON.stringify(createBoundedFlashFetch({ ...next, file: temp }).summary()) !== JSON.stringify(original)) {
        throw new Error('EVALUATION_TOTAL_CHANGED')
      }
      copyFileSync(file, file + '.before-' + maxCalls, constants.COPYFILE_EXCL)
      renameSync(temp, file)
    } catch (error) {
      unlinkSync(temp)
      throw error
    }
    if (process.platform !== 'win32') {
      const dir = openSync(dirname(file), 'r')
      try { fsyncSync(dir) } finally { closeSync(dir) }
    }
    return createBoundedFlashFetch(next).summary()
  } finally { closeSync(handle); unlinkSync(lock) }
}
