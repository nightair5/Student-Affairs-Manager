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
