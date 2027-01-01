import { closeSync, constants, copyFileSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createBoundedFlashFetch } from './flash-ledger.mjs'

// One authorized change, only for the existing, reconciled evaluation ledger.
// Invoked by a local CLI operation, never by the server or a network route.
export function extendEvaluationLimit(file) {
  const previous = { file, maxCalls: 1200, limitMicroCny: 30_000_000 }
  const lock = file + '.lock'
  const handle = openSync(lock, 'wx', 0o600)
  try {
    const original = createBoundedFlashFetch(previous).summary()
    if (original.paused || original.reservedMicroCny || original.calls !== 965 || original.settledCalls !== 965
        || original.inputTokens !== 3432908 || original.outputTokens !== 888225 || original.settledMicroCny !== 13971616) {
      throw new Error('UNRECONCILED_EVALUATION')
    }
    const state = JSON.parse(readFileSync(file, 'utf8'))
    const temp = file + '.' + randomUUID() + '.tmp'
    const out = openSync(temp, 'wx', 0o600)
    try {
      writeFileSync(out, JSON.stringify({ ...state, maxCalls: 1300 }))
      fsyncSync(out)
    } finally { closeSync(out) }
    const next = { ...previous, maxCalls: 1300 }
    if (JSON.stringify(createBoundedFlashFetch({ ...next, file: temp }).summary()) !== JSON.stringify(original)) {
      throw new Error('EVALUATION_TOTAL_CHANGED')
    }
    copyFileSync(file, file + '.before-1300', constants.COPYFILE_EXCL)
    renameSync(temp, file)
    if (process.platform !== 'win32') {
      const dir = openSync(dirname(file), 'r')
      try { fsyncSync(dir) } finally { closeSync(dir) }
    }
    return createBoundedFlashFetch(next).summary()
  } finally { closeSync(handle); unlinkSync(lock) }
}
