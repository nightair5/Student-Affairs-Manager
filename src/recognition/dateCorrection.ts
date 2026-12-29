import { revisedDelivery, type DeliveryChannel } from './deliveryChannel'
import { isBackground, readAction, revisionPattern, type LocalAction } from './localActions'
import { bindVenue } from './eventVenue'
import { holdForReview, pendingAttribute } from './timingNotes'
import type { ScopedAction } from './noticeScope'
import { shiftedDay, type LocalTimeMatch } from './localTime'

interface Clause {
  start: number
  end: number
  text: string
  breakBefore: string
  meetingCarry?: boolean
}

type ReadTimes = (value: string) => LocalTimeMatch[]
const delayed = /(?:延期|推迟|延后|延迟|顺延|提前)(?:了|啦)?$/u
const withdrawn = /^(?:截止(?:日期|时间)?)?(?:目前|现已|现|现在|已经|已)?(?:改期|延期|推迟|延后|延迟|顺延)(?:了|啦)?$/u
const oldLead = /^(?:原定|原来|之前|此前|原截止时间|原收件日)(?:于|为|是)?[：:]?(?:前)?$/u
const confirmed = /(?:最终|现已|现)(?:确)?定(?:为|于|在)/u
const replacement = revisionPattern.source + '|' + confirmed.source
const markerPattern = new RegExp(replacement, 'gu')
const qualifier = /(?:目前|现已|现|现在|已经|已|再次|又|再|后|最终)?/u.source
const continuation = new RegExp('^' + qualifier + '(?:(?:截止(?:时间|日期)?|日期|时间)' + qualifier + ')?'
  + '(?:' + replacement + ')[：:]?(?:之前|前|了)?$', 'u')
const adjacent = (piece?: Clause) => piece && /^[，,][ \t]*$/u.test(piece.breakBefore)

const meeting = /^(?:线[上下])?(?:开(?:个|班|例)?会|会议|班会|例会|召开会议)$/u
const changeLead = new RegExp('^(.*?)[，,]?(?:时间)?(?:现已|现在|现|再次|又|再)?(?:' + revisionPattern.source + ')[：:]?$', 'u')
const tentativeChange = /(?:可能|暂定|拟|或将)$/u
const unasserted = /(?:尚未|并未|还未|未|(?:还|并)?没(?:有)?|不(?:会|再)?|是否|能否)$/u

function meetingSubject(text: string) {
  // A bare venue needs to pass the same campus place check as a normal meeting.
  const body = text.replace(/^(?:在|到|赴|去)/u, '')
  const action = readAction(/^[A-Za-z]?-?\d+[A-Za-z]?开/u.test(body) ? text : body, true)
  if (action?.kind !== 'event') return
  const name = action.location && body.startsWith(action.location) ? body.slice(action.location.length) : body
  if (meeting.test(name)) return { name, location: action.location }
}

// A denied or proposed time isn't itself an appointment. Keep a request to
// check the proposal ("请确认是否改为…") on the ordinary task path.
function proposedMeeting<T extends Clause>(source: string, piece: T, readTimes: ReadTimes) {
  if (!piece.text.includes('会') || !revisionPattern.test(piece.text)) return
  const times = readTimes(piece.text)
  if (times.length !== 1) return
  const prefix = changeLead.exec(piece.text.slice(0, times[0].start).replace(/\s+/gu, ''))?.[1]
  if (prefix === undefined) return
  const before = prefix.replace(unasserted, '').replace(tentativeChange, '').replace(/时间$/u, '')
  const after = piece.text.slice(times[0].end).trim()
  if (before && !meeting.test(before) || after && !meetingSubject(after)) return
  if (unasserted.test(prefix) || /[？?]/u.test(source.charAt(piece.end))) return 'skip'
  if (tentativeChange.test(prefix)) return { ...piece, meetingLabel: after || before, tentative: true }
}

// A chain of changes may repeat the meeting verb or update its venue.
function continuedMeeting(label: string, part: string, time: LocalTimeMatch) {
  const prefix = changeLead.exec(part.slice(0, time.start).replace(/\s+/gu, ''))?.[1]
  if (prefix === undefined || prefix.replace(tentativeChange, '')) return
  const tail = part.slice(time.end).trim()
  const updated = tail && meetingSubject(tail)
  if (tail && (!updated || updated.name !== meetingSubject(label)?.name)) return
  return { meetingLabel: updated && updated.location ? tail : label, tentative: !!prefix }
}

const dayChange = /^(?:截止(?:日期|时间)?|提交时间)?(?:现已|已|现)?(顺延|推迟|延期|延后|延长|提前)(?:了)?([1-9]\d{0,3}|两|[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])(天|日|个?自然日|个?工作日)$/u

/** Only a standalone statement attached to one deadline. Do not shift
 * another subject, a proposed date or a prior correction. */
export function shiftDeadline(item: ScopedAction, line: string, quote: string, zone: string) {
  const update = dayChange.exec(line.replace(/[ \t]+/gu, ''))
  if (!update || item.kind !== 'task' || !item.times.length || item.previousDates?.length
    || item.after || item.reviewWithdrawal || item.conditional || item.optional || item.times.some(t => t.proposed)
    || !/^(?:提交|上交|交|上传|递交|报送|补交|交付)$/u.test(item.verb)
    || !quote.startsWith(item.quote) || /[，,]/u.test(item.quote)) return false
  const [, change, count, unit] = update
  const [before] = item.times
  const reason = item.times.length !== 1 ? '涉及多个时点，无法确定调整范围'
    : unit.endsWith('工作日') ? '需按学校的工作日安排计算' : undefined
  const value = reason ? null : shiftedDay(before, count, change === '提前', zone)
  item.quote = quote
  if (item.times.length === 1 && before.normalizedValue) item.previousDates = [before.rawText]
  item.times = [{
    start: quote.length - line.length, end: quote.length, rawText: line,
    normalizedValue: value, precision: value ? before.precision : 'vague',
    needsConfirmation: !value, isAllDay: !!value && before.isAllDay, isRangeEnd: false,
    hasDate: false, hasClock: false, calendarShift: true,
    calendarEvidence: before.calendarEvidence, monthEvidence: before.monthEvidence,
    ...(!value && { calendarIssue: reason ?? '无法可靠推算出新的当地日期和时间' }),
  }]
  return true
}

// An explicit shift still applies when the next clause proposes or denies
// another change. Do not treat an arbitrary comma as an assertion boundary.
const adjacentPart = /^[ \t]*[，,]([^，,。!！?？；;\r\n]{1,450})/u
const repeatsShift = (part: string) => dayChange.test(part.replace(/[ \t]+/gu, '').replace(/^(?:又|再)/u, ''))

export function shiftBoundary(source: string, end: number, item: ScopedAction, readTimes: ReadTimes) {
  const rest = source.slice(end, end + 452)
  if (/^[ \t]*(?:[。!！；;\r\n]|$)/u.test(rest)) return true
  const next = adjacentPart.exec(rest)?.[1]?.trim()
  if (!next) return false
  if (revisionPattern.test(next) || confirmed.test(next) || repeatsShift(next) || pendingAttribute(next)?.timing) return true
  // A new dated instruction for a different object also closes the shift.
  const times = readTimes(next)
  if (times.length !== 1 || !times[0].hasDate || !/^(?:另)?(?:请)?(?:于|在)?$/u.test(next.slice(0, times[0].start).trim())) return false
  const body = next.slice(times[0].end).trim().replace(/^(?:之?前)?(?:请)?/u, '')
  const other = readAction(body, true)
  return !!other && !other.inferred && other.title === body && !!other.object
    && !other.object.includes(item.object) && !item.object.includes(other.object)
}

// The previous deadline was already changed by a number of days. Resolve
// new directional changes against that day, not the original day.
export function reviseShift(item: ScopedAction, part: string, times: LocalTimeMatch[], quote: string,
  rest: string, readTimes: ReadTimes) {
  const [shift] = item.times
  if (!shift?.calendarShift) return false
  const asking = /^[ \t]*[？?]/u.test(rest) || /[吗么呢]\s*$/u.test(part)
  const repeat = repeatsShift(part)
  const last = times.at(-1)
  const tail = last && part.slice(last.end).trim().replace(/^(?:之前|前|了)/u, '').replace(/[吗么呢]$/u, '')
  if (!repeat && (!last || tail && tail !== item.title)) return false
  if (repeat && asking) return true
  let before: LocalTimeMatch = shift
  let end = 0
  const previous = [...(item.previousDates ?? []), shift.rawText]
  let issue = repeat ? '多次调整的基准日期需确认' : undefined
  for (const time of repeat ? [] : times) {
    const prefix = part.slice(end, time.start).replace(/\s+/gu, '').replace(/^(?:之前|前)?[，,]/u, '')
    const marker = prefix.startsWith(item.object) ? prefix.slice(item.object.length) : prefix
    const change = marker.match(revisionPattern)?.[0] ?? ''
    if (!end && change) {
      const lead = marker.slice(0, marker.indexOf(change))
      const firm = lead.replace(unasserted, '').replace(tentativeChange, '')
      // A repeated verb inside the question is not a second hand-in task.
      if ((asking || firm !== lead) && continuation.test(firm + change)) return true
    }
    if (!continuation.test(marker)) {
      if (!end) return false
      issue = '包含多个候选时间，未确定最终期限'
      break
    }
    if (asking) return true
    if (end) previous.push(before.rawText)
    before = checkRevision(before, change, [time])[0]
    issue = before.calendarIssue
    if (issue) break
    end = time.end
  }
  // A further bare date is an alternative, not a second implicit revision.
  const next = adjacentPart.exec(rest)
  const choice = next?.[1].trim().replace(/^(?:或(?:者)?|还是)/u, '')
  if (next && choice && quote.length + next[0].length <= 500
    && (repeatsShift(choice) || readTimes(choice)[0]?.rawText === choice)) {
    quote += next[0]
    issue = '包含多个候选时间，未确定最终期限'
  }
  item.quote = quote
  if (!item.previousDates?.length) issue = '无法确定本次调整对应的原截止时间'
  else item.previousDates = previous
  const start = quote.lastIndexOf(part.trim())
  item.times = issue ? [{
    ...shift, start, end: start + part.trim().length, rawText: part.trim(), normalizedValue: null, precision: 'vague', needsConfirmation: true,
    calendarShift: false, calendarIssue: issue, isAllDay: false,
  }] : [{ ...before, rawText: before.rawText + (part.slice(end).match(/^\s*(?:之前|前)/u)?.[0] ?? '') }]
  return true
}

export function linkedMeeting(event: LocalAction, task: LocalAction, line: string, inline: boolean) {
  return meeting.test(event.object.replace(/^(?:参加|出席)/u, ''))
    && (inline || /^(?:请|须|需|要|应|务必|记得)*(?:携带|带)/u.test(line))
    && !/(?:另一次|下次|另一场|其他|活动的|会议的|培训的|答辩的|比赛的)/u.test(task.object)
}

/** A meeting can be updated by a named clause even if a carry instruction
 * intervenes. A date in the item name is not part of the change. */
export function changeAdjacentMeeting(event: ScopedAction, task: ScopedAction | undefined, line: string,
  quote: string, readTimes: ReadTimes) {
  const label = event.object.replace(/^(?:参加|出席)/u, '')
  if (!meeting.test(label)) return false
  if (event.times.length !== 1 && !(event.times.length === 2 && event.times[1].isRangeEnd)) return false
  const name = /^(?:本次|该)?(会议|开会|例会|班会)/u.exec(line)
  if (name && name[1] !== '会议' && name[1] !== label) return false
  const part = name ? line.slice(name[0].length) : line
  const postponed = withdrawn.test(part)
  if (!postponed && !revisionPattern.test(part)) return false
  const times = readTimes(part)
  if (times.slice(1).some((time, i) => !time.isRangeEnd
    && !continuation.test(part.slice(times[i].end, time.start).replace(/^[，,]\s*/u, '')))) return false
  const change = times.length && continuedMeeting(label, part, { ...times[0], end: times[times.length - 1].end })
  if (!postponed && !change) return false
  const { current, previousDates } = effectiveDates(part, times, false, event.times[0])
  if (change && change.tentative) {
    event.times = current.map(holdForReview)
  } else {
    event.previousDates = [...(event.previousDates ?? []), ...event.times.map(time => time.rawText), ...previousDates]
    event.times = current
    const location = change && readAction(change.meetingLabel, true)?.location
    if (location) {
      delete event.location
      delete event.venueNote
      delete event.venueConflict
      bindVenue(event, location, line)
    }
  }
  if (task && quote.startsWith(task.quote)) task.quote = quote
  event.quote = quote
  return true
}

/** A revision can repeat the predicate or omit it after a negative original
 * ("今天不开会，改为明天"). Require two dates and account for both sides;
 * a venue on the effective side supersedes the old one. */
function meetingCorrection<T extends Clause>(source: string, first: T, next: T | undefined, readTimes: ReadTimes) {
  if (!first.text.includes('会')) return
  const last = revisionPattern.test(first.text) ? first : next && adjacent(next) && revisionPattern.test(next.text) ? next : undefined
  if (!last || last.end - first.start > 450 || /[？?]/u.test(source.charAt(last.end))) return
  const text = source.slice(first.start, last.end)
  const times = readTimes(text)
  if (times.length !== 2 || times[1].isRangeEnd) return
  const [from, to] = times
  const middle = changeLead.exec(text.slice(from.end, to.start).replace(/\s+/gu, ''))
  if (!middle || !/^(?:原定于?|从|由)?$/u.test(text.slice(0, from.start).trim())) return
  const tentative = tentativeChange.test(middle[1])
  const original = middle[1].replace(unasserted, '').replace(tentativeChange, '').replace(/[，,]$/u, '')
  const before = original.replace(/^(?:不再|不)/u, '')
  const after = text.slice(to.end).replace(/\s+/gu, '')
  const previous = meetingSubject(before)
  const current = after ? meetingSubject(after) : undefined
  if (!previous || after && current?.name !== previous.name) return
  if (unasserted.test(middle[1])) {
    // An inline denial preserves the original schedule. Keep the span for
    // verbatim evidence and expose only the asserted time to date extraction.
    if (last !== first || original !== before) return
    return { ...first, text: text.slice(0, from.end), meetingLabel: before }
  }
  const meetingLabel = current?.location ? after : original !== before ? previous.name : before
  return { ...first, text, end: last.end, meetingLabel, tentative }
}

// An inline question can finish an already stated obligation without a
// comma. Separate the speech act from its object, retaining the entire
// original span for evidence. Only a genuine proposal needs a new clock.
function inlineProposal<T extends Clause>(source: string, piece: T, readTimes: ReadTimes,
  withoutTimes: (text: string, times: LocalTimeMatch[]) => string) {
  const marker = revisionPattern.exec(piece.text)
  if (!marker || !marker.index || piece.text.length > 450) return
  const prefix = piece.text.slice(0, marker.index).trimEnd()
  const denied = unasserted.test(prefix) || /[？?]/u.test(source.charAt(piece.end)) || /吗\s*$/u.test(piece.text)
  if (!denied && !tentativeChange.test(prefix)) return
  const [from, to, extra] = readTimes(piece.text)
  if (!from || !to || extra || from.end > marker.index || to.start < marker.index + marker[0].length
    || to.isRangeEnd || !/^\s*(?:前|吗)?\s*$/u.test(piece.text.slice(to.end))) return
  const original = prefix.replace(unasserted, '').replace(tentativeChange, '').trimEnd()
  const subjectText = withoutTimes(original, [from])
  if (!readAction(subjectText, true) || isBackground(subjectText)) return
  return denied ? { ...piece, text: original } : { ...piece, subjectText: original, tentative: true }
}

/** Only a subjectless confirmation can complete an adjacent tentative date
 * across a full stop. Never search backwards across unrelated statements. */
export function correctionClauses<T extends Clause>(source: string, pieces: T[], readTimes: ReadTimes,
  withoutTimes: (text: string, times: LocalTimeMatch[]) => string) {
  const result: Array<T & { subjectText?: string; meetingLabel?: string; tentative?: boolean; revisedChannel?: DeliveryChannel; withdrawn?: boolean; oldNote?: string }> = []
  for (let i = 0; i < pieces.length; i++) {
    if (pieces[i].meetingCarry) { result.push(pieces[i]); continue }
    const proposal = proposedMeeting(source, pieces[i], readTimes)
    if (proposal === 'skip') continue
    const first: (typeof result)[number] = proposal ?? meetingCorrection(source, pieces[i], pieces[i + 1], readTimes)
      ?? inlineProposal(source, pieces[i], readTimes, withoutTimes) ?? pieces[i]
    if (first.end !== pieces[i].end) i++
    const next = pieces[i + 1]
    const postponed = delayed.test(first.text.trim())
    if (next && /^[，,。][ \t]*$/u.test(next.breakBefore) && next.end - first.start <= 450
      && /暂定|拟于|原定/u.test(first.text) && !isBackground(first.text) && confirmed.test(next.text)) {
      const current = readTimes(next.text)
      const label = withoutTimes(next.text, current)
      if (current.length === 1 && readTimes(first.text).length === 1 && label.match(confirmed)?.[0] === label) {
        result.push({ ...first, text: source.slice(first.start, next.end), end: next.end, subjectText: first.text })
        i++
        continue
      }
    }
    // In a day shift such as 顺延1日, 1日 is a duration, not a calendar date.
    if (!adjacent(next) || isBackground(first.text) || dayChange.test(first.text.replace(/[ \t]+/gu, ''))) { result.push(first); continue }
    const retiredTime = /^(?:原定时间|原截止时间|原时间)(?:已经|已)?作废$/u.test(next.text.trim())
    const change = retiredTime || postponed || revisionPattern.test(first.text) || revisionPattern.test(next.text)
      || withdrawn.test(next.text.trim())
    if (!change) { result.push(first); continue }
    const firstTimes = readTimes(first.text)
    const nextTimes = readTimes(next.text)
    const isOldNote = nextTimes.length === 1 && oldLead.test(withoutTimes(next.text, nextTimes))
    if (isOldNote && firstTimes.length && revisionPattern.test(first.text)) {
      result.push({ ...first, end: next.end, oldNote: nextTimes[0].rawText })
      i++
      continue
    }
    const hasOldClause = (postponed && isOldNote || retiredTime && firstTimes.length) && adjacent(pieces[i + 2])
    let end = hasOldClause ? i + 1 : i
    let cancelled = false
    let revisedChannel: DeliveryChannel | undefined
    if (postponed || firstTimes.length) {
      const firstText = withoutTimes(first.text, firstTimes)
      const subject = first.meetingLabel ? meetingSubject(first.meetingLabel)?.name
        : (implicitDeadline(firstText, true) ?? readAction(firstText, true))?.object.replace(/^参加/u, '')
      while (adjacent(pieces[end + 1]) && pieces[end + 1].end - first.start <= 450) {
        const part = pieces[end + 1].text
        if (/[？?]/u.test(source.charAt(pieces[end + 1].end))) break
        const times = end === i ? nextTimes : readTimes(part)
        const label = withoutTimes(part, times)
        const rest = subject && label.startsWith(subject) ? label.slice(subject.length) : label
        if (!times.length && withdrawn.test(rest)) { cancelled = true; end++; break }
        if (!times.length) break
        const meetingChange = first.meetingLabel && times.length === 1 && continuedMeeting(first.meetingLabel, part, times[0])
        if (meetingChange) Object.assign(first, meetingChange)
        else if (!continuation.test(rest)) {
          const channel = times.length === 1 && revisedDelivery(first.text, firstText, part, rest)
          if (!channel) break
          revisedChannel = channel
        }
        end++
      }
    }
    if (end === i || hasOldClause && end === i + 1) {
      result.push(first)
      continue
    }
    const last = pieces[end]
    result.push({ ...first, text: source.slice(first.start, last.end), end: last.end, subjectText: first.text, revisedChannel, withdrawn: cancelled })
    i = end
  }
  return result
}

/** Compare only what is known on both sides. A date without a clock
 * cannot decide which of two times on the same day was earlier. */
function checkRevision(before: LocalTimeMatch | undefined, marker: string, current: LocalTimeMatch[]) {
  const [after] = current
  if (!before?.normalizedValue || !after || !/^(?:提前|推迟|延期|延后|顺延|延长|延迟)/u.test(marker)) return current
  if (!after.normalizedValue && !after.calendarIssue) return current
  const early = marker.startsWith('提前')
  if (after.normalizedValue) {
    const length = before.isAllDay || after.isAllDay ? 10 : 19
    const a = before.normalizedValue.slice(0, length)
    const b = after.normalizedValue.slice(0, length)
    if (early ? b <= a : b >= a) return current
  }
  const calendarIssue = '与原文“' + marker + '”的先后顺序不符'
  return current.map(time => ({ ...time, calendarIssue, normalizedValue: null, isAllDay: false,
    needsConfirmation: true, precision: 'vague' as const }))
}

/** Use the last explicit replacement in source order. The new deadline may
 * have moved earlier. An old date survives only as text for the review note. */
export function effectiveDates(text: string, times: LocalTimeMatch[], cancelled?: boolean, prior?: LocalTimeMatch) {
  let index = 0
  let before = prior
  let change = ''
  // A dated event can itself end in a withdrawal, without a second clause.
  const retired = times.length && delayed.test(text.trim()) && !/(?:不|未|无须|无需|不再|不会|没有|是否|可能|或将|申请|如|若)[^，,。；;]{0,16}(?:延期|延后|延迟|推迟|顺延|提前)/u.test(text)
  if (cancelled || retired) index = times.length
  else for (const marker of text.matchAll(markerPattern)) {
    const end = marker.index + marker[0].length
    let next = index
    while (next < times.length && times[next].start < end) next++
    if ((next > 0 || prior) && next < times.length && /^[\s：:]*$/u.test(text.slice(end, times[next].start))
      && !/(?:未|没有|不|并未|不再|格式|名称|题目|标题|命名|文件名)$/u.test(text.slice(0, marker.index))) {
      if (next > 0) before = times[next - (times[next - 1].isRangeEnd ? 2 : 1)]
      change = marker[0]
      index = next
    }
  }
  return { current: checkRevision(before, change, times.slice(index)), previousDates: times.slice(0, index).map(t => t.rawText) }
}

export function implicitDeadline(text: string, corrected: boolean): LocalAction | null {
  const label = text.match(/^([^：:，、]{0,28}(?:报告|材料|摘要|论文|作业|方案|稿|作品|表|文档|海报))(.+)$/u)
  if (!label || !/^(?:还是|仍然是|仍是|仍为)(?:前)?$/u.test(label[2])
    && !(corrected && /^(?:原定于?|原来|原收件日为?|截止(?:时间)?[由从]?|延期|推迟|延后|延迟|顺延|提前)(?:了|啦)?$/u.test(label[2]))) return null
  const subject = label[1]
  if (!subject || /^(?:提交|请|需|要|上传|由|学校|学院|老师|办理|参加)/u.test(subject)) return null
  return { kind: 'task', verb: '提交', object: subject, title: '提交' + subject, inferred: true }
}
