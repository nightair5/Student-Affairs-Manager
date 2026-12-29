import { readAction, type LocalAction } from './localActions'

const label = /^(?:提交|递交|报送|上传)(?:渠道|地点|方式|地址|平台)(?:(?:现已|现|已)?(?:改为|变更为|调整为)|为|是|[：:]|另行通知|待定)/u
const submits = /^(?:递交|提交|交|上传|交付|发送|上交|补交|报送|交至|交到|发至|发到|传到|传至)$/u
const routeEnd = /(?:系统|网站|平台|邮箱|小程序|网盘|客户端|办公室|教务处|服务中心|窗口|前台|(?:楼|中心|处|办公室|大厅|馆|室)[A-Za-z]?\d{1,4}(?:室|号|窗口)?)$/u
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
  if (/或/u.test(line)) {
    const [left, right] = text.split(/或者?/u)
    const a = /(?:到|至|在|通过)(.{2,36})$/u.exec(left)
    const b = /^(?:在|通过)?(.{2,36}?)(?:提交|上传|发送|交付|递交|报送|上交|补交).*$/u.exec(right)
    if (right && a && destination(a[1]) && destination(b?.[1] ?? right)) {
      const first = compact(left)
      const base = first.slice(0, first.length - compact(a[0]).length)
      const body = /^(?:通过|在)/u.test(a[0]) && b
        ? base + compact(right).replace(/^(?:在|通过)?/u, '').slice(compact(b[1]).length)
        : /(?:提交|上传|递交|发送|报送|上交|补交|交付).+$/u.test(base) ? base : first
      return { text: body, review: true }
    }
  }
  const prefix = /(?:通过|在|登录)((?:(?!通过|在|登录|\d{1,2}月|\d{1,2}日).){2,48}?)(?:中|上|里|内)?(?=\s*(?:提交|上传|发送|交付|递交|报送|上交|补交))/u.exec(line)
  const before = prefix && destination(prefix[1])
  const suffix = /(?:至|到)\s*([^至到，,。；;]{2,48})$/u.exec(line)
  const after = suffix && destination(suffix[1])
  if (before && after || !before && !after) return { text }
  if (before && prefix) return { text: text.replace(compact(prefix[0]), ''), name: before }
  if (!after || !suffix || !/(?:交|上传|发送|报送|递交|发|传)/u.test(line.slice(0, suffix.index))) return { text }
  // With “把申请表交到…”, the preposition is part of the parsed verb.
  // With “提交申请表至…”, it would otherwise be included in the object.
  const tail = compact(suffix[0])
  const base = text.endsWith(tail) ? text.slice(0, -tail.length) : ''
  const postfix = /(?:提交|上传|递交|发送|报送|上交|补交|交付).+$/u.test(base)
  return { text: postfix ? base : text, name: after }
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
