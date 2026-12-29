import { audienceText, type ReplyLead } from './actorContext'
import { meetingRequest } from './afterMeeting'
import { isBackground, readAction, type LocalAction } from './localActions'
import { noticeActor, roleHeading } from './noticeActor'
import type { LocalTimeMatch } from './localTime'

type Clause = { text: string; start: number; end: number; breakBefore: string }
const answer = /确认|回复|告知|核对|核实/u
const question = /是否|能否|可否|能不能|可不可以|去不去|来不来|要不要/u
const deliveryQuestion = new RegExp('(?:' + question.source + ').{0,32}?(?:提交|上交|上传|带|递交|报送|填写|填报|交(?!接|通|流|易|互|换))', 'u')
const activity = /参加|出席|参会|到场|开会|答辩|会议|培训|讲座|班会|说明会/u
const condition = /^(?=如|若|只有|.+的(?:同学|学生|人员)$)(?:如(?:果)?|若|只有)?((?:能|可以|不能|无法)(?:参加|出席).{1,60}?)(?:的(?:同学|学生|人员))?$/u
const request = /^(?:才|请|应|需|须|务必|于|最晚|在|之前|前)*(回复|确认|告知|核对|核实)$/u
const rsvp = /^(?:请|应|需|须|务必|于|最晚|在|之前|前)*(?:回复|确认)(?:是否(?:能|可以)?|能否|可否)(?:参加|出席|到场)$/u

function reply(verb: string, object: string): LocalAction {
  object = object.replace(/^一下\s*/u, '')
  return { kind: 'task', verb, object, title: verb + object }
}

// An attendance question is the object of a reply. Neither a named
// activity nor a question particle establishes an instruction to attend.
const attendance = /(?:是否(?:能|可以|需要)?|能否|可否|能不能|可不可以|要不要|可以|需要|能)?(?:参加|出席|到场)|去不去|来不来/u

const dottedDate = /^\d{1,2}[.．]\d{1,2}(?=$|\s|的|日|号)/u

function activityTopic(label: string) {
  const name = label.replace(dottedDate, '').replace(/^的/u, '')
  if (name === '活动') return true
  if (/请|务必|参加|出席|回复|确认|必须|须|应|需/u.test(name)) return false
  const parsed = readAction(name, true)
  return parsed?.kind === 'event' && parsed.title === name
}

// Null consumes just the question. Undefined delegates to the other clause rules.
function frontedReply<T extends Clause>(first: T, next: T | undefined, plain: (s: string) => string,
  readTimes: (s: string) => LocalTimeMatch[]) {
  const line = first.text.trim()
  const raw = (dottedDate.test(line) ? line : audienceText(line)).replace(/^请问\s*/u, '')
  if (raw.length > 150 || !question.test(raw) && !/[吗么]$/u.test(raw)) return
  const at = readTimes(raw)[0]?.start
  const subject = at ? raw.slice(0, at).trim() : ''
  const role = roleHeading(subject)
  const actor = role ? { role, mention: subject, text: raw } : noticeActor(raw)
  const replyLead = { text: first.text, breakBefore: first.breakBefore, actor }
  const text = actor.mention && raw.startsWith(actor.mention) ? raw.slice(actor.mention.length).trimStart() : raw
  const ask = attendance.exec(text)
  if (!/[吗么]$/u.test(text) && !(ask && question.test(ask[0]))) return

  const instruction = (body: string) => {
    const label = plain(body)
    const actor = noticeActor(label)
    const command = actor.mention ? actor.text.replace(actor.mention, '') : label
    return request.exec(command.replace(/(回复|告知)我$/u, '$1'))?.[1]
  }
  // An answer to a standalone question requires a nearby instruction.
  // Never cross a line or replace a response that has its own object.
  const follow = (object: string) => {
    if (!next || next.end - first.start > 450 || next.start - first.end !== next.breakBefore.length
      || !/^[，,？?]$/u.test(next.breakBefore)) return null
    const repeated = attendance.exec(next.text)
    const body = repeated && question.test(repeated[0]) && repeated.index + repeated[0].length === next.text.trimEnd().length
      ? next.text.slice(0, repeated.index) : next.text
    const verb = instruction(body)
    return verb ? { ...next, text: body, replyLead, contextStart: first.start, reply: reply(verb, object) } : null
  }
  if (!ask) {
    if (activityTopic(plain(text.slice(0, -1)).replace(/^有/u, ''))) return follow(text)
    return
  }
  const before = text.slice(0, ask.index)
  const after = text.slice(ask.index + ask[0].length).replace(/[吗么]$/u, '')
  const predicate = question.test(ask[0]) ? ask[0] : '是否' + ask[0]
  if (answer.test(before) && !/^(?:请)?确认/u.test(before)) {
    // When the activity precedes the request, only the request itself
    // supplies a deadline. Use contextStart to retain the complete quote.
    const topic = /^(.{1,60}?(?:会议|会|讲座|答辩|培训|面试|活动))/u.exec(before)?.[1]
    if (!topic || after || !activityTopic(plain(topic))) return
    const body = before.slice(topic.length)
    const verb = instruction(body)
    if (!verb) return noticeActor(plain(body)).role === 'staff' ? null : undefined
    const object = predicate + topic
    const paired = /^(?:请)?确认$/u.test(body) && follow(object)
    return paired || { ...first, start: first.start + first.text.indexOf(text) + topic.length,
      replyLead, contextStart: first.start, text: body, reply: reply(verb, object) }
  }
  const intro = /^(?:请)?确认(?:一下)?/u.exec(before)?.[0] ?? ''
  const head = before.slice(intro.length)
  // A request following the question can supply its own deadline without
  // a punctuation break. A bare question may also have no event label.
  if (!intro && answer.test(after) && (!head || activityTopic(plain(head)))) {
    const verb = instruction(after)
    if (verb) return { ...first, start: first.end - first.text.length + first.text.lastIndexOf(after),
      replyLead, contextStart: first.start, text: after, reply: reply(verb, predicate + head) }
  }
  if ((head || after) && !activityTopic(plain(head + after))) return
  const object = after || /去不去|来不来/u.test(predicate) ? head + predicate + after : predicate + head
  return follow(object) ?? (intro ? { ...first, replyLead, text: intro, reply: reply('确认', object) } : null)
}

// Keep the response object opaque to date parsing. "会前确认" is
// a timing instruction, not the name of the activity being asked about.
function relativeReply(text: string, plain: (s: string) => string) {
  const match = answer.exec(text)
  if (!match) return
  const head = text.slice(0, match.index + match[0].length)
  const object = text.slice(head.length).trim()
  if (!question.test(object) || object.length > 78 || isBackground(head)
    || /的(?:同学|学生|人员|队伍|团队|申请人)/u.test(object)) return
  const instruction = meetingRequest(head)
  if (!instruction) return
  const actor = noticeActor(plain(instruction))
  if (actor.role === 'staff') return null
  const command = actor.mention ? actor.text.replace(actor.mention, '') : actor.text
  if (request.test(command.replace(/^再/u, ''))) return { text: head, reply: reply(match[0], object) }
}

/** Only the outer request supplies a reply deadline. Keep the whole question
 * as the action object and the original source span as evidence, including
 * any suggested changes to the activity being discussed. */
export function responseClauses<T extends Clause>(pieces: T[], readTimes: (s: string) => LocalTimeMatch[],
  withoutTimes: (s: string, times: LocalTimeMatch[]) => string) {
  const plain = (s: string) => withoutTimes(s, readTimes(s))
  const result: Array<T & { reply?: LocalAction; replyLead?: ReplyLead; checkAttendance?: boolean; contextStart?: number }> = []
  for (let i = 0; i < pieces.length; i++) {
    const first = pieces[i]
    const next = pieces[i + 1]
    // “后天的说明会，能参加吗？” has one topic split by a comma.
    // Read the continuation in place and keep the original evidence span.
    if (next && /^[，,]$/u.test(next.breakBefore) && next.end - first.start < 300) {
      const questionText = next.text.trim()
      const ask = attendance.exec(questionText)
      if (ask?.index === 0 && (question.test(ask[0]) || /[吗么]$/u.test(questionText))) {
        const label = plain(audienceText(first.text.trim()))
        if (activityTopic(label)) {
          const joined = { ...first, text: first.text.trimEnd() + next.text.trimStart(), end: next.end }
          const combined = frontedReply(joined, pieces[i + 2], plain, readTimes)
          if (combined !== undefined) {
            if (combined) result.push(combined)
            i += combined && combined.end !== joined.end ? 2 : 1
            continue
          }
        }
        if (/^(?:有|举行|举办|召开)|定在$/u.test(label) && readAction(label, true)?.kind === 'event') {
          result.push({ ...first, checkAttendance: true })
          continue
        }
      }
    }
    const relative = relativeReply(first.text, plain)
    if (relative === null) continue
    if (relative) { result.push({ ...first, ...relative }); continue }
    const front = frontedReply(first, next, plain, readTimes)
    if (front === null) continue
    if (front) {
      result.push(front)
      if (front.end !== first.end) i++
      continue
    }
    const text = first.text
    const paired = next && /^[，,][ \t]*$/u.test(next.breakBefore) && next.end - first.start <= 450 && answer.test(next.text)
    if ((!activity.test(text) && !deliveryQuestion.test(text)) || !paired && !answer.test(text)) { result.push(first); continue }
    const times = readTimes(text)
    if (!times.length && !question.test(text) && !/(?:确认|回复)(?:参加|出席)/u.test(text)) { result.push(first); continue }
    const intro = /^(.{1,68}?的(?:同学|学生|人员))(?=(?:才)?(?:请|应|需|须|务必))/u.exec(text)?.[1]
    const audience = intro && condition.exec(intro)?.[1]
    if (audience && intro && times.some(t => t.end <= intro.length)) {
      const body = text.slice(intro.length)
      const command = request.exec(withoutTimes(body, readTimes(body)))
      if (command) {
        result.push({ ...first, start: first.start + intro.length, contextStart: first.start, text: body,
          checkAttendance: true, reply: reply(command[1], audience) })
        continue
      }
    }
    const verb = answer.exec(text)
    const head = verb ? text.slice(0, verb.index + verb[0].length) : ''
    const object = text.slice(head.length).trim()
    // “请确认参加明天的说明会” gives the reply verbatim. Keep an
    // embedded time only when it introduces the named activity.
    const attend = /^(?:参加|出席)/u.exec(object)?.[0]
    const mention = attend && times.find(time => time.start >= head.length)
    const direct = (verb?.[0] === '确认' || verb?.[0] === '回复') && attend
      && (!mention || text.slice(head.length, mention.start).trim() === attend)
      && activityTopic(plain(object.slice(attend.length)).replace(/^(?:定于)?(?:举行|举办|召开)的/u, ''))
    const asked = object.length <= 78 && (direct || question.test(object) && (activity.test(object) || deliveryQuestion.test(object)))
    const label = withoutTimes(text, times)
    if (paired && !isBackground(text)) {
      const body = withoutTimes(next.text, readTimes(next.text))
      const follow = request.exec(body)
      const restricted = condition.exec(text.trim())
      if (restricted && /^(?:请|于|在|之前|前)*(?:无需|无须|不用|不必)再?(?:回复|确认)$/u.test(body)) {
        i++
        continue
      }
      const standalone = !verb && /(?:是否(?:能|可以)?|能否|可否)(?:参加|出席|到场)$/u.test(object)
        && readAction(label, true)?.kind !== 'task'
      if (follow && (restricted || asked && (standalone || /^(?:请)?确认$/u.test(head)))) {
        result.push({ ...next, breakBefore: first.breakBefore, contextStart: first.start,
          reply: reply(follow[1], restricted?.[1] ?? object), checkAttendance: !!restricted })
        i++
        continue
      }
      // A scheduled event is real, but a request for attendance intentions
      // does not oblige the reader to go. Leave explicit directions alone.
      if (rsvp.test(body) && /^(?:有|举行|举办|召开|的)?(?:说明会|培训|讲座|会议|班会|答辩)$/u.test(label)) {
        result.push({ ...first, checkAttendance: true })
        continue
      }
    }
    if (verb && asked && !isBackground(head) && (readAction(label, true)?.verb === verb[0]
      || /^(?:告知|核实)$/u.test(verb[0]) && request.test(withoutTimes(head, readTimes(head))))) {
      result.push({ ...first, text: head, reply: reply(verb[0], object) })
      continue
    }
    result.push(first)
  }
  return result
}
