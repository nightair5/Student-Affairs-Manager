import { conditionPattern, isBackground, readAction, type LocalAction } from './localActions'
import { singleDelivery } from './deliveryEmphasis'
import type { ScopedAction } from './noticeScope'

type Clause = { text: string; start: number; end: number; breakBefore: string }

// Resolve an omitted form only across an immediate, affirmative instruction.
// A separate date belongs to the hand-in, never to the earlier fill-in.
export function formHandoff(first: ScopedAction, text: string, join: string, times: ScopedAction['times'], channel?: string) {
  if (first.verb !== '填写' || !singleDelivery(first) || first.channel || first.channelReview || first.reviewWithdrawal
    || first.materials[0].choice || !/^(?:问卷|[\p{Script=Han}A-Za-z0-9]{1,28}(?:表单?|问卷|申请单|登记单))$/u.test(first.object)
    || /[和与或及]|是否|另|其他/u.test(first.object) || times.length > 1) return
  const prefix = /^(?:请|务必|需要|应|需|须|先|再|然后|于|在|之?前)*/u
  const when = first.times[0]?.rawText.replace(/\s+/gu, '')
  const line = first.quote.replace(/\s+/gu, '')
  if ((when ? line.replace(when, '') : line).replace(prefix, '') !== first.title) return
  const tail = channel && text.endsWith(channel) ? text.slice(0, -channel.length).replace(/[至到]$/u, '') : text
  const match = /^(提交|上传)(.*)$/u.exec(tail.replace(/^并(?:且|同时)?/u, '').replace(prefix, ''))
  if (!match || match[2] && match[2] !== first.object) return
  const [a] = first.times
  const [b] = times
  if (a?.needsConfirmation || b?.needsConfirmation || a?.proposed || b?.proposed) return
  const shared = !b ? !a || join.startsWith('并') : !!a?.normalizedValue && a.normalizedValue === b.normalizedValue
  if (b && (!b.normalizedValue || a?.normalizedValue && b.normalizedValue < a.normalizedValue)) return
  const action: LocalAction = { kind: 'task', verb: match[1], object: first.object, title: match[1] + first.object }
  return { action, shared }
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
