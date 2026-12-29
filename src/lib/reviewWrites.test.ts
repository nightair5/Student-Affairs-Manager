import { expect, it } from 'vitest'
import { createReviewWrites } from './reviewWrites'

it('orders a late autosave before the latest draft edit and confirmation readback', async () => {
  const write = createReviewWrites()
  let release!: () => void
  const pause = new Promise<void>(resolve => { release = resolve })
  const log: string[] = []
  const a = write(async () => { await pause; log.push('旧标题') })
  const b = write(async () => { log.push('最终标题') })
  const read = write(async () => log.at(-1))
  await Promise.resolve()
  expect(log).toEqual([])
  release()
  await Promise.all([a, b])
  await expect(read).resolves.toBe('最终标题')
  expect(log).toEqual(['旧标题', '最终标题'])
})

it('reports storage failure to the caller but does not block a later retry', async () => {
  const write = createReviewWrites()
  const failed = write(async () => { throw new Error('test storage failure') })
  const retry = write(async () => 'saved')
  await expect(failed).rejects.toThrow('test storage failure')
  await expect(retry).resolves.toBe('saved')
})

it('requests a navigation warning until the last queued change settles, including a failed save', async () => {
  const page = new EventTarget()
  const enqueue = createReviewWrites(page)
  const mayLeave = () => page.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  expect(mayLeave()).toBe(true)
  let release!: () => void
  const pause = new Promise<void>(resolve => { release = resolve })
  const first = enqueue(async () => 'saved')
  const last = enqueue(async () => { await pause; throw new Error('test failure') })
  expect(mayLeave()).toBe(false)
  await first
  expect(mayLeave()).toBe(false)
  release()
  await expect(last).rejects.toThrow('test failure')
  expect(mayLeave()).toBe(true)
  await enqueue(async () => 'retried')
  expect(mayLeave()).toBe(true)
})
