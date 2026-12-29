import type { LocalTimeMatch } from './localTime'
import type { ScopedAction } from './noticeScope'

export interface WithdrawalNote {
  field?: '提交要求'
  quote: string
  message: string
}

const noLonger = /^(?:现|现在|目前)?(?:不再需要|不再要求|无需再?|无须再?|不再|不需要)(提交|上传|上交|交|参加|出席|报名)(.*)$/u
const status = /^(.*?)(?:现已|现|已|已经|目前已)?(?:取消|作废|撤销)(?:了)?$/u
const decision = /^(?:现已|已|已经|现决定)(?:取消|撤销)(.+)$/u
const original = /^原(?:定|计划)(?:于|在)?(?:之前|前)?(?:的)?/u
const generic = /^(?:该项要求|该事项|该安排|原安排|该任务|该活动|本次活动|本次安排|该项任务)?$/u
const timeOnly = /^(?:原定|原|原定的)?(?:截止时间|截止日期|时间|日期|提交时间|活动时间)$/u
const delivered = /^(?:提交|上交|交|报送|上传|递交|交付)$/u

function sameDate(item: ScopedAction, dates: LocalTimeMatch[]) {
  if (!dates.length) return true
  if (dates.length !== 1 || item.times.length !== 1) return false
  const mentioned = dates[0].normalizedValue
  const active = item.times[0].normalizedValue
  // A relative day alone is never auto-scheduled. It can still identify
  // a meeting when both clauses explicitly name that same relative day.
  const day = dates[0].rawText
  if (item.kind === 'event' && active && !mentioned && /^(?:今天|今日|明天|明日|后天|大后天)$/u.test(day)) {
    return item.times[0].rawText.startsWith(day)
  }
  return !!mentioned && !!active && (mentioned === active || dates[0].isAllDay && active.slice(0, 10) === mentioned)
}

function refersTo(item: ScopedAction, rawTarget: string) {
  const name = item.object.replace(/^(?:参加|出席|的)/u, '')
  if (rawTarget === '该活动' || rawTarget === '本次活动') return item.kind === 'event'
  if (rawTarget === '该任务' || rawTarget === '该项任务') return item.kind === 'task'
  if (generic.test(rawTarget)) return true
  const target = rawTarget.replace(/^(?:该|本次)/u, '')
  if (target === '会议' && item.kind === 'event' && /^(?:线[上下])?(?:开会|班会|例会|会议)$/u.test(name)) return true
  return target === name || target === item.title || target === name + item.verb
    || target === item.verb + '要求' || target === '提交要求' && delivered.test(item.verb)
}

// Compare the raw clauses as well as the parsed object. A later audience
// restriction or date can have been stripped before the background check.
function deliveryUpdate(item: ScopedAction, text: string, quote: string, removed: Set<ScopedAction>): WithdrawalNote | undefined {
  const [material] = item.materials
  if (item.kind !== 'task' || !delivered.test(item.verb) || item.conditional || item.optional || item.inferred
    || item.after || item.roleQuote || item.previousDates?.length || item.times.length > 1 || removed.has(item)
    || item.materials.length !== 1 || material.name !== item.object || material.conditional
    || !text.startsWith(item.object)) return
  const clauses = quote.replace(/[？?]$/u, '').split(/[，,]/u)
  if (clauses.length !== 2 || clauses[0].trim() !== item.quote || clauses[1].replace(/\s+/gu, '') !== text) return

  const update = /^(是否|能否|可否)?(可以?不|免于?|无需|无须|不必|不用|暂不|暂缓|暂停|不再)(提交|交|上交|上传|递交|报送|交付)([吗么])?$/u.exec(text.slice(item.object.length))
  if (!update) return
  const [, ask, mode, verb, particle] = update
  const submit = /^(?:交|提交|上交|递交)$/u
  if (verb !== item.verb && !(submit.test(verb) && submit.test(item.verb))) return

  const question = ask || particle || /[？?]$/u.test(quote)
  if (!question && mode === '不再') {
    removed.add(item)
    return { quote, message: '“' + item.title + '”的要求已取消。本次建议已移除，已确认的事项保持不变。' }
  }
  item.reviewWithdrawal = { deliveryQuote: quote }
  item.quote = quote
  material.quote = quote
  const field = '提交要求'
  if (question) return { quote, field, message: '通知在询问“' + item.title + '”的要求，请核对后再选择。' }
  if (mode.startsWith('暂')) {
    item.times = []
    return { quote, field, message: '“' + item.title + '”已暂缓，请核对后续安排和截止时间。' }
  }
  item.optional = true
  material.conditional = true
  return { quote, field, message: '“' + item.title + '”不作强制要求，可自行决定是否提交。' }
}

/** Called only for a comma-adjacent background clause. This affects the
 * current extraction only, before any task or event ids are allocated. */
export function withdrawal(
  group: ScopedAction[], text: string, dates: LocalTimeMatch[], quote: string, removed: Set<ScopedAction>,
  meeting?: ScopedAction, sharesCarry = false,
): WithdrawalNote | undefined {
  if (!group.length || quote.length > 500) return
  const question = /[？?]$/u.test(quote) || /是否(?:已经|已)?(?:取消|作废|撤销)|(?:取消|作废|撤销)了?[吗么]$/u.test(text)
  const statement = question ? text.replace(/是否(?=(?:已经|已)?(?:取消|作废|撤销))/u, '').replace(/[吗么]$/u, '') : text
  const waived = noLonger.exec(statement)
  const raw = status.exec(statement)?.[1] ?? decision.exec(statement)?.[1]
  if (!waived && raw === undefined) {
    if (group.length !== 1 || meeting || dates.length) return
    return deliveryUpdate(group[0], text, quote, removed)
  }
  const target = raw?.replace(original, '') ?? ''
  const dateChange = !!raw && (timeOnly.test(raw) || !target && original.test(raw) && dates.length > 0)
  const candidates = group.filter(item => {
    if (removed.has(item) || !sameDate(item, dates)) return false
    if (waived) {
      const [, verb, object] = waived
      return (verb === item.verb || verb === '提交' && delivered.test(item.verb))
        && (!object || object === item.object.replace(/^(?:参加|出席)/u, ''))
    }
    const subject = dates.length && item.kind === 'event' ? target.replace(/^的(?=(?:会议|开会|班会|例会)$)/u, '') : target
    return dateChange || refersTo(item, subject)
  })
  const last = group[group.length - 1]
  // A named cancellation can still refer to the meeting if the item is
  // needed for a different occasion. Only remove genuinely shared duties.
  const linked = meeting && candidates.includes(meeting)
    && (sharesCarry || /^(?:本次|该)?(?:会议|开会|班会|例会)$/u.test(target))
  if (!candidates.length || !linked && !candidates.includes(last)) return
  if (question) {
    for (const candidate of candidates) candidate.reviewWithdrawal = 'status'
    return { quote, message: '通知询问是否取消，请核对后再选择。' }
  }
  if (candidates.length > 1) {
    for (const candidate of candidates) candidate.reviewWithdrawal = 'status'
    return { quote, message: '通知提到了取消，但涉及多项安排。请核对取消范围后再选择。' }
  }
  const [item] = candidates
  const title = item.title.replace(/^的/u, '')
  // A range is a single schedule. Several independent dates need a decision.
  if (item.times.length > 1 && !(item.times.length === 2 && item.times[1].isRangeEnd)) {
    item.reviewWithdrawal = 'status'
    return { quote, message: '通知涉及多个时间，请核对取消范围后再选择。' }
  }
  if (dateChange) {
    if (!item.times.length) return
    item.times = []
    item.previousDates = []
    item.reviewWithdrawal = 'status'
    return { quote, message: '“' + title + '”的原时间已作废，新时间待确认。' }
  }
  removed.add(item)
  if (linked && sharesCarry) {
    const when = item.times[0]?.rawText
    const name = (when ? when + '的' : '') + (title === '开会' ? '会议' : title)
    return { quote, message: name + '已取消，参会和携带物品的要求已从本次建议中移除。已确认的事项保持不变。' }
  }
  return { quote, message: '通知已取消“' + title + '”，本次不再生成这项建议。已确认的事项保持不变。' }
}
