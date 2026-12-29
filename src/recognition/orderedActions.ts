import { conditionPattern, endingFill, fillVerb, isBackground, namedForm, startingDelivery, optionalPattern, readAction, type LocalAction } from './localActions'
import { singleDelivery } from './deliveryEmphasis'
import { materialName } from './materialGroups'
import type { ScopedAction } from './noticeScope'
import type { LocalTimeMatch } from './localTime'
import type { WithdrawalNote } from './withdrawn'
import { noticeActor } from './noticeActor'

type Clause = { text: string; start: number; end: number; breakBefore: string }

// A bare second clock can borrow the date only when the two clock times
// establish a clear order. Never move a reversed clock to tomorrow silently.
function handoffClock(first: LocalTimeMatch | undefined, later: LocalTimeMatch | undefined, text: string) {
  if (!first?.hasDate || !first.hasClock || !first.normalizedValue || !later?.hasClock || later.hasDate
    || later.needsConfirmation || !later.normalizedValue) return
  const prefix = text.slice(0, later.start).match(/当天\s*$/u)?.[0] ?? ''
  const stamp = { ...later, start: later.start - prefix.length, rawText: prefix + later.rawText }
  if (first.normalizedValue < later.normalizedValue) return stamp
  return { ...stamp, normalizedValue: null, needsConfirmation: true, precision: 'vague' as const,
    calendarIssue: '没有给出独立日期，按同一天计算不能排在填写之后' }
}

// Only step across clauses already attributed to this submission. Inspect
// the following clause separately so a later correction still blocks it.
function requirementEnd(item: ScopedAction, source: string, start: number, end: number) {
  const [primary, ...extra] = item.materials
  const fields = new Set(primary.fieldQuotes ?? [])
  for (const file of extra) {
    if (file.choice || file.conditional || !file.quote.includes(file.name)
      || !/^(?:另附|须附|需附|附上|随表附|并附|请附|一并附)/u.test(file.quote)) return
    fields.add(file.quote)
  }
  let cursor = end
  for (const part of source.slice(end, end + 245).matchAll(/[，,]([^，,。；;！!？?\r\n]+)/gu)) {
    if (end + part.index !== cursor) break
    const clause = part[1].trim()
    const counted = primary.quantity && primary.quote.endsWith(part[0].trimEnd()) && /^一式.+份$/u.test(clause)
    if (!counted && !fields.has(clause)) break
    cursor += part[0].length
  }
  if (cursor - start > 430 || extra.some(file => !source.slice(end, cursor).includes(file.quote))) return
  return cursor
}

// The form is named only in the second clause. Wait until actors, later
// corrections and file fields have been resolved before adding a prerequisite.
export function earlierForms(source: string, readTimes: (s: string) => LocalTimeMatch[], notes: WithdrawalNote[]) {
  const starts = new Map<ScopedAction, { head: string; start: number; end: number; clause: string }>()
  function collect(item: ScopedAction, start: number, piece: Clause) {
    if (startingDelivery.exec(item.verb)?.[2] !== '' || piece.start <= start || piece.end - start > 240) return
    const head = /^([^，,。；;！？!?\r\n]+?)\s*(?:[，,]|并(?:且|同时)?)\s*$/u.exec(source.slice(start, piece.start))
    if (head && endingFill.test(head[1]) && item.materials.length === 1 && item.quote === piece.text.trim()) {
      starts.set(item, { head: head[1], start, end: piece.end, clause: item.quote })
    }
  }

  let added = 0
  function expand(item: ScopedAction, _index: number, items: ScopedAction[]): ScopedAction[] {
    const link = starts.get(item)
    const [later] = item.times
    if (!link || !later || item.channelReview || item.reviewWithdrawal || item.combinedVerb) return [item]
    // The form name is shared. Formats, destinations and copies describe
    // only the later submission and must not be required for filling it in.
    const file = item.materials[0]
    if (!file) return [item]
    const name = file.quantity ? file.name : materialName(item.object)
    if (!namedForm(name) || !singleDelivery({ ...item, object: name, materials: [file] }) || file.choice) return [item]
    const { head, start, end, clause } = link
    const cursor = requirementEnd(item, source, start, end)
    if (cursor === undefined) return [item]
    const times = readTimes(head)
    const [first] = times
    if (times.length !== 1) return [item]
    const left = (head.slice(0, first.start) + '@' + head.slice(first.end)).replace(/\s+/gu, '')
    const clock = handoffClock(first, later, clause)
    const right = clause.replace(clock?.rawText ?? later.rawText, '@').replace(/\s+/gu, '')
    const quote = source.slice(start, end).trim()
    const rest = /^(?:[，,]|[。；;]\s*(?=以上))\s*([^，,。；;！？!?\r\n]{1,60})/u.exec(source.slice(cursor, cursor + 64))
    const tail = rest?.[1].trim()
    const restriction = tail && (tail.startsWith(name) && isBackground(tail)
      || cursor > end && /^(?:以上(?:均|都)?(?:取消|作废)|改为|更正为|现改为)/u.test(tail)
      || /^以上(?:时间|日期|要求).*(?:待定|暂定|取消)$/u.test(tail)
      || /^(?:以上)?(?:均|都)?(?:由)?(?:班长|学院|老师|导师|工作人员|辅导员|任课教师|指导教师)负责$/u.test(tail)
      || /^以上(?:均|都)?(?:无需|不必)(?:学生|同学|本人)(?:操作|办理|填写|交件|提交|上传)$/u.test(tail)
      || /^(?:暂不|无需|不必|可不)(?:提交|上传|交)$/u.test(tail))
    const masked = left.replace('@', '')
    const uncertain = isBackground(masked) || conditionPattern.test(masked) || optionalPattern.test(masked)
      || noticeActor(masked).role === 'staff' || /是否|能否|可否|负责|统一|请问|班长|自愿/u.test(masked)
    if (restriction || uncertain && !/^请/u.test(right) || /由(?!学生|本人|大家|同学|全体同学).{1,14}(?:提交|上传)/u.test(right)) {
      const evidence = restriction && rest ? source.slice(start, cursor + rest[0].length).trim() : quote
      notes.push({ field: '提交要求', quote: evidence, message: '请核对是否由你负责填写和交件。' })
      return [{ ...item, reviewWithdrawal: { deliveryQuote: evidence } }]
    }
    const label = right.replace(/^(?:并(?:且|同时)?|再)?(?:请|应|需|须)?(?:于|在)?@(?:再)?/u, '')
    const target = item.verb + item.object
    const ending = endingFill.exec(left)
    if (!ending || !/^(?:请(?:大家)?|务必|必须|须|应|需|先)*(?:于|在)?@(?:之?前)?(?:先)?$/u.test(left.slice(0, ending.index))
      || label === right || !(label === target || item.channel && (label === target + '至' + item.channel.name || label === target + '到' + item.channel.name))
      || !/^\s*(?:[。！!；;\r\n]|$)/u.test(source.slice(cursor, cursor + 12)) || items.length + added >= 20
      || !first.hasDate || !later.hasDate && !clock || first.needsConfirmation || later.needsConfirmation || later.proposed
      || !first.normalizedValue || !later.normalizedValue || !clock && first.normalizedValue >= later.normalizedValue
      || first.normalizedValue.slice(0, 10) === later.normalizedValue.slice(0, 10) && (!first.hasClock || !later.hasClock)) return [item]
    const rawText = first.rawText + (head.slice(first.end).match(/^\s*(?:之前|前)/u)?.[0] ?? '')
    const verb = fillVerb(ending[0])
    const title = verb + name
    const fill: ScopedAction = { kind: 'task', title, verb, object: name, quote, conditional: false,
      optional: false, times: [{ ...first, rawText }], stage: item.stage,
      materials: [{ name, quote, conditional: false, format: [] }] }
    added++
    const relative = clock || /^(?:同日|当日|次日|第二天)/u.test(later.rawText)
    return [fill, { ...item, times: clock ? [clock] : item.times, ...(relative ? { contextQuote: quote } : {}),
      after: { title, quote } }]
  }
  return { collect, expand }
}

// Resolve an omitted form only across an immediate, affirmative instruction.
// A separate date belongs to the hand-in, never to the earlier fill-in.
export function formHandoff(first: ScopedAction, text: string, join: string, times: ScopedAction['times'], body: string, channel?: string) {
  if (!endingFill.test(first.verb) || !singleDelivery(first) || first.channel || first.channelReview || first.reviewWithdrawal
    || first.materials[0].choice || !namedForm(first.object) || times.length > 1) return
  const prefix = /^(?:请|务必|需要|应|需|须|先|再|然后|于|在|之?前)*/u
  const when = first.times[0]?.rawText.replace(/\s+/gu, '')
  const line = first.quote.replace(/\s+/gu, '')
  const source = (when ? line.replace(when, '') : line).replace(prefix, '')
  const word = source.slice(0, -first.object.length)
  if (!source.endsWith(first.object) || word !== '填' && endingFill.exec(word)?.index !== 0 || fillVerb(word) !== first.verb) return
  const tail = channel && text.endsWith(channel) ? text.slice(0, -channel.length).replace(/[至到]$/u, '') : text
  const [a] = first.times
  const [b] = times
  if (a?.needsConfirmation || b?.needsConfirmation || a?.proposed || b?.proposed) return
  const clock = handoffClock(a, b, body)
  const predicate = tail.replace(/^并(?:且|同时)?/u, '').replace(prefix, '')
  const match = startingDelivery.exec(clock?.rawText.startsWith('当天') ? predicate.replace(/^当天(?:之?前)?/u, '') : predicate)
  if (!match || match[2] && match[2] !== first.object) return
  const shared = !b ? !a || join.startsWith('并') : !clock && !!a?.normalizedValue && a.normalizedValue === b.normalizedValue
  if (b && !clock && (!b.normalizedValue || a?.normalizedValue && b.normalizedValue < a.normalizedValue)) return
  const action: LocalAction = { kind: 'task', verb: match[1], object: first.object, title: match[1] + first.object }
  return { action, shared, clock }
}

// Only a separate, named action on each side supports an ordered pair.
// “售后服务报告” and “考后总结” do not have a second predicate.
const boundary = /之后再?|然后|后再?|再/gu
const directive = /^(?:(?:请大家|请|务必|还要|应|需|须|先|再|然后|于|在|之前|前|最迟|最晚|将|把))*(?:填写|填报|提交|交(?!流|互|通|换)|上传|递交|报送|上交|下载|打印|领取|制作|撰写|准备|出示|签署|签字|核对|发送|参加|出席)/u

function step(input: string) {
  if (!directive.test(input) || isBackground(input) || conditionPattern.test(input)) return false
  const parsed = readAction(input, false)
  return !!parsed && !parsed.inferred && !!parsed.object && !/^(?:后|前|完毕|完成|成功|通过|结束|的)/u.test(parsed.object)
}

export function orderedClauses(pieces: Clause[], stripDates: (s: string) => string) {
  const out: Clause[] = []
  for (const piece of pieces) {
    const text = piece.text
    if (text.length > 240 || !/[后再]/u.test(text) || isBackground(text) || /(?:或者?|任选|二选一|审核|批准|收到)/u.test(text)) {
      out.push(piece)
      continue
    }
    let from = 0
    let join = piece.breakBefore
    for (const match of text.matchAll(boundary)) {
      const after = match.index + match[0].length
      if (match.index <= from || after >= text.length) continue
      const first = text.slice(from, match.index)
      const second = text.slice(after)
      const left = stripDates(first)
      if (!step(left)) continue
      const right = stripDates(second)
      const form = /填写.+(?:表单?|问卷)$/u.test(left) && /^(?:于|在)?(?:之?前)?(?:提交|上传)$/u.test(right)
      if (!form && !step(right)) continue
      out.push({ text: first, start: piece.start + from, end: piece.start + match.index, breakBefore: join })
      from = after
      join = match[0]
    }
    out.push(from ? { text: text.slice(from), start: piece.start + from, end: piece.end, breakBefore: join } : piece)
  }
  return out
}

export function orderedAfter(separator: string, text: string) {
  return /^(?:之后再?|然后|后再?|再)$/u.test(separator)
    || /^[，,]$/u.test(separator) && /^(?:然后|再)(?!次|说|者|见)/u.test(text)
}

// An institutional decision or a previously completed registration is a
// condition on the following request, never a step assigned to the student.
export function prerequisite(text: string) {
  const match = /^(?:待|在|经)?(?:(?:学院|学校|老师|导师|教务处|资料|材料|资格)?(?:审核|审查|初审|复审|审批)(?:通过|合格)|(?:学院|学校|老师|导师|教务处)?批准|收到(?:录取|入选|获奖|确认|通过)?(?:通知|回复|邮件|短信)|报名(?:成功)?|填写完成)(?:之)?后(.*)$/u.exec(text)
  if (!match) return
  const request = match[1]
  if (!request || directive.test(request) || /^(?:另|还|才|方可|再|请|于|在|应|须|需|可以)/u.test(request)) return request
}
