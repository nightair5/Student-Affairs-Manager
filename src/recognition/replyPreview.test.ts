import { describe, expect, it } from 'vitest'
import { releaseHours } from './externalTiming'
import { previewReplyDeadline } from './replyDeadline'

describe('hour-based reply window preview', () => {
  it.each([
    ['发布后24小时内', 24], ['公布后的12小时内', 12], ['自结果发布之时起6 小时内', 6],
    ['发布后0小时内', null], ['发布后1天内', null], ['收到后48小时内', null],
    ['活动发布后24小时内', null], ['发布后1.5小时内', null],
  ])('only accepts clearly evidenced hours in %s', (raw, expected) => {
    expect(releaseHours(raw)).toBe(expected)
  })
  it('adds elapsed hours through the spring transition', () => {
    expect(previewReplyDeadline('2026-03-07T12:15', 24, 'America/New_York')).toBe('2026-03-08T13:15')
  })
  it('adds elapsed hours through the autumn transition', () => {
    expect(previewReplyDeadline('2026-10-31T12:15', 24, 'America/New_York')).toBe('2026-11-01T11:15')
  })
  it.each(['2026-11-01T01:15', '2026-10-31T01:15', '2026-03-08T02:25', '2026-02-29T02:25',
    '1900-01-01T02:25', '2026-03-10', '2026-03-10T09:00Z'])('does not silently disambiguate %s', value => {
    expect(previewReplyDeadline(value, 24, 'America/New_York')).toBeUndefined()
  })
  it('never applies an unknown zone, a partial hour or invalid duration', () => {
    const value = '2026-12-29T15:00'
    expect(previewReplyDeadline(value, 24, 'missing/zone')).toBeUndefined()
    for (const hours of [1.5, 0, -1, 1000, NaN]) expect(previewReplyDeadline(value, hours, 'Asia/Shanghai')).toBeUndefined()
  })
})
