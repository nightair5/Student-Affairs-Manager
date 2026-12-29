import { conditionPattern, endingFill, fillVerb, isBackground, namedForm, startingDelivery, optionalPattern, readAction, type LocalAction } from './localActions'
import { requirementEnd, restrictionAfter } from './formChanges'
import { isFormPreparation, requestEndorsement } from './formEndorsement'
import { deliveryRoute } from './deliveryChannel'
import { singleDelivery } from './deliveryEmphasis'
import { materialName } from './materialGroups'
import type { ScopedAction } from './noticeScope'
import type { LocalTimeMatch } from './localTime'
import type { WithdrawalNote } from './withdrawn'
import { noticeActor, roleHeading } from './noticeActor'

type Clause = { text: string; start: number; end: number; breakBefore: string }

// Year ambiguity affects scheduling, not which document an explicit
// action refers to. Both clauses must still have their own calendar date.
function pendingYearPair(a?: ScopedAction['times'][number], b?: ScopedAction['times'][number]) {
  return !!a?.hasDate && !!b?.hasDate && !!(a.yearMissing || b.yearMissing)
    && [a, b].every(t => !t.proposed && !t.calendarIssue && !t.isRangeEnd
      && (t.yearMissing || !t.needsConfirmation && !!t.normalizedValue))
}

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

// A destination can make an actor look like the document in “由班长交到…”.
export function monitorHandIn(text: string) {
  return /^(?:请|于|在|之?前|由)*班长(?:负责|统一|请|于|在|之?前)*(?:(?:提交|上交|递交|交回|补交|上传|报送)(?!的)|交(?=到|至|$))/u.test(text)
}

export function delegatedHandIn(text: string) {
  const match = /^(?:请|于|在|之?前)*由(.{2,12}?)(?:负责|统一|请|于|在|之?前)*(?:(?:提交|上交|递交|交|上传|报送)(?:至|到)|交回)/u.exec(text)
  return !!match && (match[1] === '班长' || roleHeading(match[1]) === 'staff')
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
    const pendingYear = pendingYearPair(first, later)
    const clock = handoffClock(first, later, clause)
    const right = clause.replace(clock?.rawText ?? later.rawText, '@').replace(/\s+/gu, '')
    const quote = source.slice(start, end).trim()
    const restriction = restrictionAfter(source, start, cursor, name, cursor > end)
    const masked = left.replace('@', '')
    const uncertain = isBackground(masked) || conditionPattern.test(masked) || optionalPattern.test(masked)
      || noticeActor(masked).role === 'staff' || /是否|能否|可否|负责|统一|请问|班长|自愿/u.test(masked)
    if (restriction || uncertain && !/^请/u.test(right) || /由(?!学生|本人|大家|同学|全体同学).{1,14}(?:提交|上传)/u.test(right)) {
      const evidence = restriction?.quote ?? quote
      notes.push({ field: '提交要求', quote: evidence, message: '请核对是否由你负责填写和交件。' })
      return [{ ...item, reviewWithdrawal: { deliveryQuote: evidence } }]
    }
    const label = right.replace(/^(?:并(?:且|同时)?|再)?(?:请|应|需|须)?(?:于|在)?@(?:再)?/u, '')
    const target = item.verb + item.object
    const ending = endingFill.exec(left)
    if (!ending || !/^(?:请(?:大家)?|务必|必须|须|应|需|先)*(?:于|在)?@(?:之?前)?(?:先)?$/u.test(left.slice(0, ending.index))
      || label === right || !(label === target || item.channel && (label === target + '至' + item.channel.name || label === target + '到' + item.channel.name))
      || !/^\s*(?:[。！!；;\r\n]|$)/u.test(source.slice(cursor, cursor + 12)) || items.length + added >= 20
      || !first.hasDate || !later.hasDate && !clock || later.proposed) return [item]
    if (!pendingYear && (first.needsConfirmation || later.needsConfirmation || !first.normalizedValue || !later.normalizedValue
      || !clock && first.normalizedValue >= later.normalizedValue
      || first.normalizedValue.slice(0, 10) === later.normalizedValue.slice(0, 10) && (!first.hasClock || !later.hasClock))) return [item]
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

// Follow only contiguous, individually dated preparation steps for one form.
// Each predecessor must be proven by its title and exact source span.
export function formPreparations(chain: ScopedAction[], separator: string, removed: Set<ScopedAction>) {
  if (chain.length < 2 || chain.length > 4 || !/^[，,]$/u.test(separator)) return
  const [fill] = chain
  if (!endingFill.test(fill.verb) || !singleDelivery(fill) || chain.some(t => removed.has(t) || t.reviewWithdrawal)) return
  const completed = new Set<string>()
  for (const [index, current] of chain.slice(1).entries()) {
    const prior = chain[index]
    if (!isFormPreparation(current.verb) || current.object !== fill.object || current.stage !== fill.stage
      || current.after?.title !== prior.title || current.after.quote !== prior.quote || !current.quote.startsWith(prior.quote)
      || !singleDelivery({ ...current, after: undefined, optional: false }) || completed.has(current.verb)) return
    if (current.optional && (current !== chain.at(-1) || !current.verb.startsWith('请'))) return
    completed.add(current.verb)
    if (current.combinedVerb?.includes('打印')) completed.add('打印')
  }
  return completed
}

const stepPrefix = /^(?:请|务必|必须|需要|应当|应|需|须|必|先|再|然后|于|在|之?前)*/u
function directFill(first: ScopedAction) {
  const when = first.times[0]?.rawText.replace(/\s+/gu, '')
  const line = first.quote.replace(/\s+/gu, '')
  const source = (when ? line.replace(when, '') : line).replace(stepPrefix, '')
  const word = source.slice(0, -first.object.length)
  return source.endsWith(first.object) && (word === '填' || endingFill.exec(word)?.index === 0)
    && fillVerb(word) === first.verb
}

function withoutDestination(text: string, channel?: string) {
  const destination = channel?.replace(/\s+/gu, '')
  return destination && (text.endsWith('至' + destination) || text.endsWith('到' + destination))
    ? text.slice(0, -destination.length - 1) : text
}

export function canPassForm(first: ScopedAction, intermediate: boolean) {
  return singleDelivery(intermediate ? { ...first, after: undefined } : first) && !first.channel && !first.channelReview
    && !first.reviewWithdrawal && !first.materials[0].choice && namedForm(first.object) && (intermediate || directFill(first))
}

// Resolve an omitted form only across an immediate, affirmative instruction.
// A separate date belongs to the hand-in, never to the earlier fill-in.
export function formHandoff(first: ScopedAction, text: string, join: string, times: ScopedAction['times'],
  body: string, preparations: ReadonlySet<string> | undefined, channel?: string, afterSignature = false) {
  const optionalStep = !!preparations && first.optional
  if (times.length > 1 || !canPassForm(optionalStep ? { ...first, optional: false } : first, !!preparations)) return
  const tail = withoutDestination(text, channel)
  const [a] = first.times
  const [b] = times
  const pendingYear = pendingYearPair(a, b)
  if (!pendingYear && (a?.needsConfirmation || b?.needsConfirmation || a?.proposed || b?.proposed)) return
  const clock = handoffClock(a, b, body)
  const predicate = tail.replace(/^并(?:且|同时)?/u, '').replace(stepPrefix, '')
  const statement = clock?.rawText.startsWith('当天') ? predicate.replace(/^当天(?:之?前)?/u, '') : predicate
  const bare = statement.endsWith(first.object) ? statement.slice(0, -first.object.length) : statement
  const endorsement = channel ? undefined : requestEndorsement(statement, first.object)
  if (endorsement && preparations?.has(endorsement.verb)) return
  const print = !channel && !preparations?.has('打印') && bare === '打印'
  const sign = !channel && !preparations?.has('签署')
    && /^(?:打印并)?(?:由?本人)?(?:手写)?(?:签字(?:确认)?|签名|签署)(?:并打印)?$/u.test(bare)
  if (sign && bare.includes('打印') && (preparations?.has('打印') || bare.indexOf('打印') !== bare.lastIndexOf('打印'))) return
  const moved = /^[把将]/u.test(statement) && statement.slice(1).startsWith(first.object)
  const match = startingDelivery.exec(moved ? statement.slice(first.object.length + 1) : statement)
  if ((optionalStep || afterSignature) && (print || sign || endorsement)) return
  if (!print && !sign && !endorsement && (!match || match[2] && (moved || match[2] !== first.object))) return
  const verb = sign ? '签署' : moved && channel && match?.[1] === '交' ? '提交' : match?.[1] ?? '打印'
  // Each separate preparation needs its own ordered deadline.
  if (!pendingYear && (print || sign || endorsement || preparations) && (!a?.normalizedValue || !b?.normalizedValue || a.normalizedValue >= b.normalizedValue
    || a.normalizedValue.slice(0, 10) === b.normalizedValue.slice(0, 10) && (!a.hasClock || !b.hasClock))) return
  // A staff signature separates the two tasks even on the same day. Check
  // all three dates together after the final hand-in has been corrected.
  const shared = !afterSignature && (!b ? !a || join.startsWith('并') : !clock && !!a?.normalizedValue && a.normalizedValue === b.normalizedValue)
  if (!afterSignature && !pendingYear && b && !clock && (!b.normalizedValue || a?.normalizedValue && b.normalizedValue < a.normalizedValue)) return
  const combinedVerb = sign && bare.includes('打印') ? (bare.startsWith('打印') ? '打印并签署' : '签署并打印') : undefined
  const action: LocalAction = endorsement ?? { kind: 'task', verb, object: first.object, combinedVerb, title: (combinedVerb ?? verb) + first.object }
  const format = sign && bare.includes('手写') ? bare.slice(bare.indexOf('手写')).replace(/并打印$/u, '') : undefined
  return { action, shared, clock, format }
}

// In “导师签字后于…前上传” the date follows the preparation. Limit
// the subject change to this clause, and keep an unspecified uploader opt-in.
export function preparedDelivery(first: ScopedAction, text: string, body: string,
  dates: LocalTimeMatch[], punctuation: string, channel?: string) {
  if (dates.length !== 1 || !dates[0].hasDate || !endingFill.test(first.verb) || !canPassForm(first, false)) return
  const prefix = /^(打印(?:并?签字)?|本人签字|(?:经?(?:指导教师|导师|老师))?签字|(?:经?学院)?盖章)(?:之)?后/u.exec(text)
  if (!prefix || !body.slice(0, dates[0].start).replace(/\s+/gu, '').startsWith(prefix[0])) return
  const request = text.slice(prefix[0].length)
  const person = /^(?:请(?:同学们?|学生)?|由(?:学生|本人)|本人|学生|同学们?)/u.exec(request)?.[0]
  const tail = request.slice(person?.length ?? 0)
  const options = tail.includes('或') ? deliveryRoute(body, tail) : undefined
  const rest = withoutDestination(options?.handoff ?? tail, channel).replace(stepPrefix, '')
  const optional = /^(?:建议|可以?(?:自行)?|自愿|按需)/u.exec(rest)
  const command = optional ? rest.slice(optional[0].length).replace(stepPrefix, '') : rest
  if (/[？?]/u.test(punctuation) || /[吗么呢]$/u.test(command) || delegatedHandIn(tail)
    || /^(?:由|是否|能否|请勿|勿|不要|无需|无须|禁止|不用|不必|暂不|不再|导师|老师|班长|学院)/u.test(command)) return null
  const parts = startingDelivery.exec(command)
  if (!parts) return
  const [, verb, object] = parts
  const separate = object && object !== first.object
  if (separate && (!/^[\p{Script=Han}A-Za-z0-9]{1,28}(?:单|表|书|报告|证明|材料)$/u.test(object)
    || /和|或|及|另|其他|是否|无需/u.test(object))) return
  const prior = first.times[0]
  const reversed = !separate && !!prior?.normalizedValue && !!dates[0].normalizedValue
    && (dates[0].normalizedValue.slice(0, 10) < prior.normalizedValue.slice(0, 10)
      || prior.hasClock && dates[0].hasClock && dates[0].normalizedValue < prior.normalizedValue)
  const name = object || first.object
  const word = prefix[1]
  const own = word.startsWith('打印') || word === '本人签字'
  const combinedVerb = !own ? undefined : (word === '本人签字' ? '签字并' : word === '打印' ? '打印并' : word + '后') + verb
  const inferred = !person && /^(?:导师|老师|指导教师|学院)/u.test(word)
  const action: LocalAction = { kind: 'task', verb, object: name, title: (combinedVerb ?? verb) + name, combinedVerb, inferred }
  const step = separate ? undefined : { action, shared: false, clock: undefined }
  return { action, step, word, format: own ? undefined : word, reversed, optional: !!optional, review: options?.review }
}

// Only a separate, named action on each side supports an ordered pair.
// “售后服务报告” and “考后总结” do not have a second predicate.
const boundary = /之后再?|然后|后再?|再/gu
const directive = /^(?:(?:请大家|请|务必|还要|应|需|须|先|再|然后|于|在|之前|前|最迟|最晚|将|把))*(?:填写|填报|提交|交(?!流|互|通|换)|上传|递交|报送|上交|下载|打印|领取|制作|撰写|准备|出示|签署|签字|核对|发送|参加|出席)/u

function step(input: string) {
  if (!directive.test(input) || isBackground(input) || conditionPattern.test(input)
    || /^打印并?签字$/u.test(input)) return false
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
