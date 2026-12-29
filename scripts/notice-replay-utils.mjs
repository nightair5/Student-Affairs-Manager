import assert from 'node:assert/strict'
import { buildLocalRecognition } from '../src/recognition/pipeline.ts'
import { tasksOf } from '../src/recognition/reviewFacts.ts'

// Synthetic text only. Each caller creates its own counter and specifies
// its section sizes separately from the generators.
export function replay() {
  const sizes = new Map()
  const failures = []
  const sources = new Set()
  let total = 0

  function check(section, source, verify) {
    sizes.set(section, (sizes.get(section) ?? 0) + 1)
    sources.add(source)
    total++
    try {
      const result = buildLocalRecognition({
        sourceType: 'text', sourceTitle: '匿名通知', content: source, projects: [], tasks: [],
        referenceTime: new Date('2026-03-08T00:00:00Z'), timezone: 'Asia/Shanghai',
      })
      assert.ok(result.evidence.every(ref => source.includes(ref.quote)), '引文与原文不符')
      verify({ ...result, tasks: tasksOf(result) })
    } catch (error) {
      failures.push({ section, source, error: String(error.message).slice(0, 250) })
    }
  }

  function report(expected, count) {
    for (const [section, size] of sizes) {
      const failed = failures.filter(row => row.section === section)
      console.log(section, size - failed.length, '/', size)
      for (const sample of failed.slice(0, 3)) console.error(JSON.stringify(sample))
    }
    console.log('合成组合通过', total - failures.length, '/', total, '去重后文本数', sources.size)
    assert.deepEqual([...sizes.values()], expected)
    assert.equal(total, count)
    if (failures.length) process.exitCode = 1
  }

  return { check, report }
}

export function* product(first, ...rest) {
  for (const value of first) {
    if (!rest.length) yield [value]
    else for (const tail of product(...rest)) yield [value, ...tail]
  }
}

export function quoted(result, row, text) {
  return result.evidence.some(e => row.evidenceIds.includes(e.id) && e.quote.includes(text))
}
