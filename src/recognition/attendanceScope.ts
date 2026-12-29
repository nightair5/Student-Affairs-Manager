import { noticeActor, roleHeading } from './noticeActor'
import { isBackground, readAction, type LocalAction } from './localActions'

type Clause = {
  text: string; start: number; end: number; breakBefore: string
  reply?: LocalAction; response?: unknown; checkAttendance?: boolean
}

const scope = /^(?:(?:无论|不论|不管)(?:是否参加|参不参加|参加与否)|参加(?:或|还是)不参加|(?:即使|哪怕|即便|就算)?不参加|(?:如若|如果|若|如)(?:能|不能|可以?|无法|不)?(?:参加|出席|参会|到场))(?:[^请须需应]{0,26}?(?:答辩|会议|培训|讲座|活动|说明会|比赛|班会|例会))?(?:的话|时(?!间))?/u
const group = /^(?:未|不)?(?:参加|参会|出席)[^须需请应]{0,24}?(?:者|的同学|的学生|的人员|时(?!间))/u
const command = /^(?:也|都|均|则|还|请|应|需|须|务必|必须|要|于|在|回复|携带|带|出示|提交|上传)/u
const bareReply = /^(?:也|都|均|则|还|请|应|需|须|务必|必须|要|于|在|之前|前|最晚|最迟)*回复$/u

export function optionalCarry(text: string) {
  return /^(?:时|参加者|参与者|参会人员)?可以?(?:自行|自)?(?:携带|带)/u.test(text.replace(/\s+/gu, ''))
}

function attendanceSubject(line: string) {
  const subject = /^(.{1,12}?)(?=(?:如果|如|若)(?:参加|参会|出席))/u.exec(line)?.[1]
  return subject && roleHeading(subject) ? subject : ''
}

export function attendanceLead(line: string) {
  const subject = attendanceSubject(line)
  const lead = group.exec(line)?.[0] ?? scope.exec(line.slice(subject.length))?.[0]
  if (lead) return subject + lead
}

function openQuestion(text: string, mark: string) {
  return /(?:参加|参会|出席|答辩|开会|会议|说明会|讲座|培训|班会)/u.test(text)
    && /(?:参加|参会|出席|携带|带)/u.test(text)
    && !/(?:回复|确认|告知|填写|提交|下载|上传|核对|阅读)/u.test(text)
    && !/交\s*是否.{1,24}(?:表|单|回执)/u.test(text)
    && (/[？?]/u.test(mark) || /(?:吗|呢|么)$|是否|能否|要不要|需不需要/u.test(text))
}

function answer(verb: string, object: string): LocalAction {
  return { kind: 'task', verb, object, title: verb + object }
}

/** A condition describes who should act. Keep the full quote but let only
 * the request following the condition contribute an action and deadline. */
export function attendanceClauses<T extends Clause>(source: string, pieces: T[], stripTimes: (s: string) => string) {
  const out: Array<T & { contextStart?: number }> = []
  for (let i = 0; i < pieces.length; i++) {
    const first = pieces[i]
    const line = first.text.trim()
    if (first.reply || first.response || first.checkAttendance || !/参加|参会|出席|到场|带/u.test(line)) {
      out.push(first)
      continue
    }
    const lead = attendanceLead(line)
    if (!lead) {
      // A time inside a question does not make the question an invitation.
      // responseClauses already handles explicit requests to answer.
      if (/^(?:我|本人)不参加(?:答辩|会议|培训|讲座|活动|比赛)$/u.test(line)) continue
      if (!openQuestion(line, source[first.end])) out.push(first)
      continue
    }
    const next = pieces[i + 1]
    const paired = lead === line && next && /^[，,]$/u.test(next.breakBefore) && next.end - first.start <= 450
    const part = paired ? next : first
    const request = paired ? part.text.trim() : line.slice(lead.length).trimStart()
    if (lead.startsWith('不参加') && (!request || isBackground(request))) continue
    if (/^(?:也)?可以?不回复/u.test(request) || /(?:吗|呢|么)$/u.test(request)) {
      if (paired) i++
      continue
    }
    const body = stripTimes(request)
    const actor = noticeActor(body)
    const named = actor.role === 'students' || actor.role === 'restricted'
    const staff = roleHeading(attendanceSubject(line)) === 'staff'
      || roleHeading(/^(.{1,12}?)请/u.exec(body)?.[1] ?? '') === 'staff'
    if (actor.role === 'staff' || staff && !named) {
      if (paired) i++
      continue
    }
    if (part.response || part.reply || !named && !command.test(request) && !optionalCarry(request)) { out.push(first); continue }
    const all = /^(?:无论|不论|不管|即使|哪怕|即便|就算|参加(?:或|还是))/u.test(lead)
      || lead.startsWith('不参加') && /^也/u.test(body)
    const missingObject = bareReply.test(body)
    const action = readAction(actor.text, false)
    if (!missingObject && (action?.kind !== 'task' || all && action.verb !== '回复')) {
      out.push(first)
      continue
    }
    if (paired) i++
    if (isBackground(request)) continue
    const object = /出席|到场/u.test(lead) ? '是否出席' : '是否参加'
    out.push({
      ...part, text: request, start: part.start + part.text.lastIndexOf(request),
      contextStart: first.start, breakBefore: first.breakBefore, checkAttendance: !all,
      ...(missingObject ? { reply: answer('回复', object) } : {}),
    })
  }
  return out
}
