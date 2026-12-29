import { isBackground, readAction, type LocalAction } from './localActions'
import type { LocalTimeMatch } from './localTime'

type Clause = { text: string; start: number; end: number; breakBefore: string }
const answer = /确认|回复|告知/u
const question = /是否|能否|可否|能不能|可不可以|去不去|来不来|要不要/u
const deliveryQuestion = /(?:是否|要不要).{0,32}?(?:提交|上交|上传|携带|递交|报送)/u
const activity = /参加|出席|参会|到场|开会|答辩|会议|培训|讲座|班会|说明会/u
const condition = /^(?=如|若|只有|.+的(?:同学|学生|人员)$)(?:如(?:果)?|若|只有)?((?:能|可以|不能|无法)(?:参加|出席).{1,60}?)(?:的(?:同学|学生|人员))?$/u
const request = /^(?:才|请|应|需|须|务必|于|最晚|在|之前|前)*(回复|确认|告知)$/u
const rsvp = /^(?:请|应|需|须|务必|于|最晚|在|之前|前)*(?:回复|确认)(?:是否(?:能|可以)?|能否|可否)(?:参加|出席|到场)$/u

function reply(verb: string, object: string): LocalAction {
  object = object.replace(/^一下\s*/u, '')
  return { kind: 'task', verb, object, title: verb + object }
}

/** Only the outer request supplies a reply deadline. Keep the whole question
 * as the action object and the original source span as evidence, including
 * any suggested changes to the activity being discussed. */
export function responseClauses<T extends Clause>(pieces: T[], readTimes: (s: string) => LocalTimeMatch[],
  withoutTimes: (s: string, times: LocalTimeMatch[]) => string) {
  const result: Array<T & { reply?: LocalAction; checkAttendance?: boolean; contextStart?: number }> = []
  for (let i = 0; i < pieces.length; i++) {
    const first = pieces[i]
    const next = pieces[i + 1]
    const text = first.text
    const paired = next && /^[，,][ \t]*$/u.test(next.breakBefore) && next.end - first.start <= 450 && answer.test(next.text)
    if ((!activity.test(text) && !deliveryQuestion.test(text)) || !paired && !answer.test(text)) { result.push(first); continue }
    const times = readTimes(text)
    if (!times.length && !question.test(text)) { result.push(first); continue }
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
    const asked = question.test(object) && (activity.test(object) || deliveryQuestion.test(object)) && object.length <= 78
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
      || verb[0] === '告知' && request.test(withoutTimes(head, readTimes(head))))) {
      result.push({ ...first, text: head, reply: reply(verb[0], object) })
      continue
    }
    result.push(first)
  }
  return result
}
