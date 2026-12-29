import { readAction } from './localActions'
import type { LocalTimeMatch } from './localTime'
import type { ScopedAction } from './noticeScope'
import { pendingVenue } from './uncertainFacts'

const pending = /[：:]?(?:未定|待定|待通知|另行通知|稍后通知|后续通知|稍后公布|尚未确定|未知)$/u
const beijing = /(?:北京时间|中国标准时间)/gu
const proposed = /(?:暂定(?:于|为|在)?|拟(?:定)?(?:于|在)|拟定为)[：:]?$/u

/** Only a named attribute determines what is pending. "另行通知" alone
 * tells us neither the field nor which event it describes. */
export function pendingAttribute(note: string, owner?: ScopedAction) {
  const compact = note.replace(/\s+/gu, '')
  const name = owner?.object.replace(/^(?:参加|出席)/u, '')
  const label = name && compact.startsWith(name) ? compact.slice(name.length) : compact
  if (pendingVenue.test(label)) return { note, venue: true, timing: false }
  if (!pending.test(label)) return
  const field = label.replace(pending, '').replace(/^具体/u, '')
  const timing = /^(?:(?:截止|开始|结束)?(?:时间|时刻|日期)(?:[、和与及]?地点)?|地点[、和与及]?时间)$/u.test(field)
  const material = /^(?:所需|提交|相关)?(?:资料|材料)(?:清单|要求)?$/u.test(field)
  if (timing || material) return { note, venue: timing && field.includes('地点'), timing }
}

function namedAttribute(text: string) {
  const subject = /^(.{1,24}?)(?=(?:具体)?(?:场地|地址|地点|教室|会场|材料|资料|时间|时刻|日期))/u.exec(text)?.[1]
  if (!subject) return
  const event = readAction(subject, true)
  if (event?.kind === 'event' && subject.endsWith(event.title)) return { subject, field: pendingAttribute(text.slice(subject.length)) }
}

// A bare event noun has no time of its own. Only an immediately following
// explicit timing note makes it a pending event.
export function pendingEvent(text: string, source: string, end: number, inlineTime?: boolean) {
  if (!inlineTime) {
    const next = /^[，,]([^。，,；;！？!?\r\n]{1,48})/u.exec(source.slice(end, end + 50))?.[1]
    if (!next || !pendingAttribute(next)?.timing) return
  }
  const action = readAction(text, true)
  if (action?.kind === 'event' && action.title === text) return action
}

export function inlineAttribute(text: string) {
  const tail = /[（(]([^（）()]{2,36})[）)]\s*$/u.exec(text)
  if (!tail || !tail.index) {
    // Let the usual parser distinguish a bare descriptive label from an
    // independently dated or explicitly requested second event.
    if (!pending.test(text.trimEnd())) return
    const named = namedAttribute(text.trim())
    if (named?.field && !named.field.timing) {
      return { ...named.field, body: text.slice(0, text.indexOf(named.subject) + named.subject.length) }
    }
    return
  }
  const body = text.slice(0, tail.index)
  const note = tail[1].trim()
  const named = namedAttribute(note)
  const attribute = named && body.includes(named.subject) ? named.field : pendingAttribute(note)
  if (attribute) return { body, ...attribute, note }
  if (note === '暂定' || /^(?:如|若)有(?:变化|变动)另行通知$/u.test(note)) {
    return { body, note, venue: false, timing: note === '暂定' }
  }
}

export function tentativeClock(text: string, times: LocalTimeMatch[]) {
  return times.some(time => {
    const prefix = text.slice(0, time.start).replace(/\s+/gu, '')
    return proposed.test(prefix.replace(beijing, '')) && !/(?:地点|场地|教室|材料|题目|主题)(?:暂定|拟定)/u.test(prefix)
      || /^\s*暂定(?:的|为.{1,24}(?:时间|日期|时刻)|[）)]|$)/u.test(text.slice(time.end))
  })
}

/** A single end clock does not also identify an event's start. Preserve the
 * source for manual entry whenever the workspace clock cannot represent it. */
export function clockConflict(text: string, zone: string, event: boolean, range: boolean) {
  if (/(?:北京时间|中国标准时间)/u.test(text) && zone !== 'Asia/Shanghai') {
    return '原文使用北京时间，请按当前时区换算后填写。'
  }
  if (event && !range && /(?:结束时间|[点时分\d]\s*(?:左右)?(?:结束|散会|闭幕)(?:$|[，,（(]))/u.test(text)) {
    return '原文给出了结束时间，请另行核对开始时间。'
  }
}

export function holdForReview(time: LocalTimeMatch) {
  if (!time.normalizedValue) return time
  return { ...time, proposed: true, precision: 'vague' as const, normalizedValue: null, isAllDay: false, needsConfirmation: true }
}

export function attachAttribute(action: ScopedAction, field: NonNullable<ReturnType<typeof pendingAttribute>>) {
  if (field.venue && action.kind === 'event') {
    action.venueNote = field.note
    delete action.location
  }
  if (!field.timing) return
  if (action.times.length) {
    action.times = action.times.map(holdForReview)
  } else {
    action.times = [{
      start: 0, end: field.note.length, rawText: field.note, normalizedValue: null, isAllDay: false, precision: 'vague',
      isRangeEnd: false, hasDate: false, hasClock: false, needsConfirmation: true,
    }]
  }
}
