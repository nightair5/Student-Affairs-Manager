import { readAction, type LocalAction } from './localActions'
import type { ScopedAction } from './noticeScope'
import { singleDelivery } from './deliveryEmphasis'

const label = /^(?:提交|递交|报送|上传)(?:渠道|地点|方式|地址|平台)(?:(?:现已|现|已)?(?:改为|变更为|调整为)|为|是|[：:]|另行通知|待定)/u
const submits = /^(?:递交|提交|交|上传|交付|交回|发送|上交|补交|报送|交至|交到|发至|发到|传到|传至)$/u
// An object after the verb distinguishes “交报告到…” from “把报告交到…”.
// The first 交 in 交接单、交通卡 etc. is part of the name.
const routeVerb = /(?:提交|上传|递交|发送|报送|上交|补交|交付|交(?!接|通|流|易|互|换|到|至))/u
const followingObject = new RegExp(routeVerb.source + '.+$', 'u')
const alternative = new RegExp('^(?:在|通过)?(.{2,36}?)' + routeVerb.source, 'u')
const beforeVerb = new RegExp(/(?:通过|在|登录)((?:(?!通过|在|登录|\d{1,2}月|\d{1,2}日).){2,48}?)(?:中|上|里|内)??/.source
  + '(?=\\s*' + routeVerb.source + ')', 'u')
const requestedReply = /(?:回复|确认(?!表|书|单)|核对|告知|说明是否|答复)/u
const routeEnd = /(?:系统|网站|平台|邮箱|小程序|网盘|客户端|办公室|教务处|服务中心|窗口|前台|院办|系办|学工办|教务办|[校院系]团委|^[A-Za-z]\d{2,4}(?:室)?|(?:楼|中心|处|办公室|大厅|馆|室)[A-Za-z]?\d{1,4}(?:室|号|窗口)?)$/u
const compact = (s: string) => s.replace(/\s+/gu, '')

export interface DeliveryChannel {
  name: string
  quote: string
}

function destination(input: string) {
  const name = input.trim()
  const key = compact(name)
  if (name.length > 48 || !/^[\p{Script=Han}A-Za-z0-9·-]{2,36}$/u.test(key)
    || /(?:或者?|且|以及|另行|指定时间|取消|改为|待定|不再|不要|无需|不得|请勿|提交|上传|\d{6})/u.test(key)) return
  return routeEnd.test(key) ? name : undefined
}

export function labeledRoute(line: string, previous?: DeliveryChannel) {
  const marker = label.exec(line.trim()) ?? (previous && /^(?:现已|现|已)?(?:改为|变更为|调整为)/u.exec(line.trim()))
  if (!marker) return
  const name = destination(line.trim().slice(marker[0].length).replace(/^[：:]\s*/u, ''))
  if (!name && !label.test(line.trim())) return
  const conflict = previous && name && previous.name !== name && !/(?:改为|变更为|调整为)/u.test(marker[0])
  return { name: conflict ? undefined : name }
}

export function canRoute(action: LocalAction) {
  return action.kind === 'task' && submits.test(action.verb)
}

/** A preposition phrase before the verb is context, not a document name or
 * the governing action. Preserve the exact source spelling for the student. */
export function deliveryRoute(line: string, text: string) {
  const verb = routeVerb.exec(text)
  if (verb && requestedReply.test(text.slice(0, verb.index))) return { text }
  if (/或/u.test(line)) {
    const [left, right, ...more] = text.split(/或者?/u)
    const a = /(?:到|至|在|通过)(.{2,36})$/u.exec(left)
    const b = alternative.exec(right)
    const other = /^(?:上传|提交|交|上交|递交|报送)(?:到|至)(.{2,36})$/u.exec(right)
    if (other && a && destination(a[1]) && destination(other[1]) && !more.length) {
      const prefix = left.slice(0, a.index)
      const omitted = /^(?:请|于|在|之?前)*(?:上传|提交|交|上交|递交|报送)$/u.test(prefix)
      if (omitted) return { text: prefix, review: true, handoff: '提交' }
    }
    if (right && a && destination(a[1]) && destination(b?.[1] ?? right)) {
      const first = compact(left)
      const base = first.slice(0, first.length - compact(a[0]).length)
      const body = /^(?:通过|在)/u.test(a[0]) && b
        ? base + compact(right).replace(/^(?:在|通过)?/u, '').slice(compact(b[1]).length)
        : followingObject.test(base) ? base : first
      // “交到甲或乙” still gives a definite action even when neither
      // destination should be selected. A different verb after 或 may not.
      const handoff = !b && /^(?:到|至)/u.test(a[0]) ? base : undefined
      return { text: body, review: true, handoff }
    }
  }
  const prefix = beforeVerb.exec(line)
  const before = prefix && destination(prefix[1])
  const suffix = /(?:至|到)\s*([^至到，,。；;]{2,48})$/u.exec(line)
  const after = suffix && destination(suffix[1])
  if (!before && !suffix) {
    // In “把表交回院办” the place follows the verb without 到/至.
    // Only strip a complete known route, never a document before a route.
    const returned = /交回\s*([^至到，,。；;]{2,48})$/u.exec(line)
    const place = returned && destination(returned[1])
    if (place && text.endsWith('交回' + compact(place))) {
      return { text: text.slice(0, -compact(place).length), name: place }
    }
  }
  if (!before && suffix && /^(?:指定地点|指定地址|指定位置)$/u.test(compact(suffix[1]))
    && text.endsWith(compact(suffix[0]))) {
    const handoff = text.slice(0, -compact(suffix[0]).length)
    if (/(?:交|提交|交回|递交|报送|上交)$/u.test(handoff)) return { text, review: true, handoff }
  }
  if (before && after || !before && !after) return { text }
  if (before && prefix) return { text: text.replace(compact(prefix[0]), ''), name: before }
  if (!after || !suffix || !/(?:交|上传|发送|报送|递交|发|传)/u.test(line.slice(0, suffix.index))) return { text }
  // With “把申请表交到…”, the preposition is part of the parsed verb.
  // With “提交申请表至…”, it would otherwise be included in the object.
  const tail = compact(suffix[0])
  const base = text.endsWith(tail) ? text.slice(0, -tail.length) : ''
  const postfix = followingObject.test(base)
  return { text: postfix ? base : text, name: after }
}

// Two coordinated verbs can share one direct object. With a comma and
// another date the omitted object is only a suggestion, never a default.
export function parallelHandIn(previous: ScopedAction, text: string, separator: string, place: string,
  dates: ScopedAction['times']): LocalAction | null | undefined {
  const joined = /^并(?:且|同时)?$/u.test(separator)
  if (!joined && (!/^[，,]$/u.test(separator) || !dates[0]?.hasDate)) return
  if (!previous.channel || previous.channelReview || previous.channel.name === place || !canRoute(previous)
    || dates.length > 1 || previous.reviewWithdrawal) return
  const destination = compact(place)
  const tail = text.endsWith('至' + destination) || text.endsWith('到' + destination)
    ? text.slice(0, -destination.length - 1) : text
  const command = tail.replace(/^(?:请|另|于|在|之?前)*/u, '')
  const match = /^(上传|提交|交回|上交|递交|报送|交)(.*)$/u.exec(command)
  if (!match || (match[1] === '上传') === (previous.verb === '上传')
    || match[2] && match[2] !== previous.object) return
  if (!singleDelivery({ ...previous, after: undefined }) || previous.materials[0].choice
    || previous.materials[0].quantity || previous.materials[0].format.length) return match[2] ? undefined : null
  const verb = match[1]
  const object = previous.object
  return { kind: 'task', verb, object, title: verb + object, inferred: !joined && !match[2] }
}

// An additional copy has its own channel and time. Only the object may be
// inferred, never a deadline or the first submission's file requirements.
export function extraDelivery(text: string, previous?: ScopedAction): LocalAction | null | undefined {
  const match = /^(?:请)?另(?:请)?(?:于|在)?(?:之前|前)?(交|提交|上交|递交)(?:一份)?(?:到|至)(.+)$/u.exec(text)
  if (!match || !destination(match[2])) return
  if (!previous || !canRoute(previous) || !singleDelivery(previous) || previous.reviewWithdrawal || previous.channelReview) return null
  const verb = match[1]
  return { kind: 'task', verb, object: previous.object, title: verb + previous.object, inferred: true }
}

// A question about the hand-in is different from an instruction to check
// whether a hand-in took place. Only inspect the governing verb's prefix
// for interrogatives, never a document name like 是否参加活动的确认表.
const handoffPredicate = new RegExp(routeVerb.source + '|填写|填报', 'u')
export function asksIfRequired(line: string, punctuation: string) {
  const text = compact(line)
  const verb = handoffPredicate.exec(text)
  if (!verb) return false
  const head = text.slice(0, verb.index)
  if (requestedReply.test(head) || /询问|查明|核实|检查|确定|调查(?!表|问卷)|统计(?!表|单)|登记(?!表)|说明能否/u.test(head)) return false
  return /[？?]/u.test(punctuation) || /[吗么呢]$/u.test(text)
    || /^(?:请问|想问)|是否|能否|可否|能不能|要不要|需不需要|是不是|可不可以/u.test(head)
}

export function asksAboutDelivery(line: string, punctuation: string) {
  const particle = /[吗么]$/u.test(line)
  const verb = /(?:提交|上交|上传|递交|报送|交(?!接|通|流|易|互|换))/u.exec(line)
  if (!verb || requestedReply.test(line.slice(0, verb.index))) return false
  if (!particle && !/[？?]/u.test(punctuation) && !/是否|能否|可否/u.test(line.slice(0, verb.index))) return false
  const body = line.replace(/[吗么]$/u, '')
  const delivery = deliveryRoute(body, compact(body))
  return !!(delivery.name || delivery.review)
}

// A correction can repeat the object or elide it. Only inherit the original
// task when the replacement has one destination and the same governing verb.
export function revisedDelivery(line: string, text: string, part: string, remainder: string): DeliveryChannel | undefined {
  const change = /^(?:现已|现|已)?(?:改为|变更为|调整为|更正为)(?:之前|前)?(.+)$/u.exec(remainder)
  if (!change) return
  const next = deliveryRoute(part, change[1])
  if (!next.name) return
  const original = readAction(deliveryRoute(line, text).text, true)
  if (!original || !canRoute(original)) return
  const end = compact(next.name)
  const tail = next.text.slice(-end.length - 1)
  const body = tail === '至' + end || tail === '到' + end ? next.text.slice(0, -tail.length) : next.text
  if (body !== original.verb && body !== original.verb + original.object) return
  return { name: next.name, quote: part.trim() }
}

export function deliveryAction(action: LocalAction, name?: string) {
  if (!name || !canRoute(action)) return action
  const verb = /^(?:交至|交到)$/u.test(action.verb) ? '提交'
    : /^(?:发至|发到)$/u.test(action.verb) ? '发送' : action.verb
  return verb === action.verb ? action : { ...action, verb, title: verb + action.object }
}
