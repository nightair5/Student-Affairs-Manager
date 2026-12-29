import { eventNoun, isBackground, readAction } from './localActions'
import type { LocalTimeMatch } from './localTime'
import { noticeActor } from './noticeActor'
import { holdForReview } from './timingNotes'

const boundary = new RegExp(
  '(开(?:个|一[场个次])?(?:小)?会|' + eventNoun.source + ')(结束)?(?:之|以)?(前后|前|后)(?!天|日)', 'u',
)
const duration = /^\s*第?(?:\d{1,4}|半|[一二两三四五六七八九十百几]{1,6})\s*(?:分钟|个?小时|天|日(?!之?前|[0-9])|周|个?工作日)(?:之?内)?/u

export function meetingRequest(text: string) {
  const match = boundary.exec(text)
  if (match) return text.slice(match.index + match[0].length).replace(duration, '')
}

function conflicts(anchor: LocalTimeMatch, time: LocalTimeMatch, before: boolean) {
  if (!anchor.normalizedValue || !time.normalizedValue) return false
  const exact = anchor.precision === 'exact' && time.precision === 'exact'
  const limit = anchor.normalizedValue.slice(0, exact ? 19 : 10)
  const due = time.normalizedValue.slice(0, exact ? 19 : 10)
  return before ? due > limit : due < limit || exact && due === limit
}

/** “17点开会后提交讲义” uses the meeting as context. Only an explicit
 * deadline belongs to the task. Before a meeting, its start is an upper
 * bound unless the source specifies a lead time or a different deadline. */
export function meetingTiming(body: string, times: LocalTimeMatch[],
  withoutTimes: (s: string, times: LocalTimeMatch[]) => string, replyVerb?: string) {
  if (!times.length) return
  const match = boundary.exec(body)
  if (!match || isBackground(body) || isBackground(withoutTimes(body, times))) return
  const anchors = times.filter(t => t.end <= match.index)
  const before = match[3] === '前'
  const anchor = before && !match[2] ? anchors[0] : anchors.at(-1)
  if (!anchor || anchors.length > 1 && !(anchors.length === 2 && anchors[1].isRangeEnd)) return
  const head = body.slice(0, match.index + match[1].length)
  if (readAction(withoutTimes(head, anchors), true)?.kind !== 'event') return

  const end = match.index + match[0].length
  const offset = duration.exec(body.slice(end))?.[0]
  let start = end + (offset?.length ?? 0)
  // “第二天12点” can already be one resolved token. When an unresolved
  // offset is followed by a clock, keep both in one prompt for review.
  const next = times.find(t => t.end > start)
  const resolvedOffset = next && next.start === end && next.normalizedValue && next.hasDate && next.hasClock
  const needsOffset = !!offset && !resolvedOffset
  if (needsOffset && next?.hasClock && !next.hasDate && !body.slice(start, next.start).trim()) start = next.end
  // Tokens such as 会议结束后2天内 can straddle the boundary.
  const remaining = times.filter(t => t.end > start)
  const request = withoutTimes(body.slice(start), remaining.map(t => ({
    ...t, start: Math.max(t.start - start, 0), end: t.end - start,
  })))
  const actor = noticeActor(request)
  if (actor.role === 'staff' || isBackground(request)
    || /(?:吗|呢|么)$|^(?:交|提交|上交|上传|填写|打印)的/u.test(actor.text)) return { ignored: true } as const
  // responseClauses already retained the question as an independent object.
  const response = replyVerb && actor.text.endsWith(replyVerb)
  if (!response && readAction(actor.text, !!remaining.length)?.kind !== 'task') return
  const deadlines = remaining.map(t => conflicts(anchor, t, before) ? holdForReview(t) : t)
  const missingEnd = before && match[2] && !anchor.isRangeEnd && !remaining.length
  if (needsOffset || missingEnd || match[3] === '前后') {
    deadlines.unshift({
      start: match.index, end: start, rawText: body.slice(match.index, start), normalizedValue: null,
      precision: 'relative', needsConfirmation: true, isAllDay: false,
      hasDate: false, hasClock: false, isRangeEnd: false,
    })
  } else if (before && !remaining.length) deadlines.push(anchor)
  return { ignored: false, text: actor.text, restricted: actor.role === 'restricted', times: deadlines } as const
}
