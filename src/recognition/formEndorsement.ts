import type { LocalAction } from './localActions'
import type { ScopedAction } from './noticeScope'

// A due date for taking a document to a signer belongs to the student.
// The addressee is not the document, nor the final delivery channel.
const transfer = /^(送交|交给|交由|送给|交|送|去找|找|联系)(指导教师|导师|老师)(签字|签名|签署)$/u

export function requestEndorsement(command: string, object: string): LocalAction | undefined {
  const request = /^[把将]/u.test(command) && command.slice(1).startsWith(object)
    ? command.slice(object.length + 1) : command
  const match = transfer.exec(request)
  if (!match) return
  const [, action, role] = match
  const verb = '请' + role + '签署'
  const title = /找|联系/u.test(action) ? verb + object : '将' + object + '交' + role + '签字'
  return { kind: 'task', verb, object, title }
}

export function withdrawnEndorsement(text: string) {
  const match = /^(?:暂不|无需|无须|不必|不用|可不|不再)(?:送交|交给|交由|送给|交|送|去找|找|联系|请)?(指导教师|导师|老师)(?:签字|签名|签署)$/u.exec(text)
  return match && '请' + match[1] + '签署'
}

export function isFormPreparation(verb: string) {
  return /^(?:打印|签署|请(?:指导教师|导师|老师)签署)$/u.test(verb)
}

export function isOptionalEndorsement(item: ScopedAction) {
  return item.optional && isFormPreparation(item.verb) && item.verb.startsWith('请')
}

// Source order is needed to assign attachments and limit withdrawals. Only
// after those decisions should the final hand-in skip an optional request.
export function skipOptionalEndorsements(items: ScopedAction[]) {
  const requests = items.filter(isOptionalEndorsement)
  if (!requests.length) return
  for (const item of items) {
    if (!item.after) continue
    const request = requests.find(step => step.stage === item.stage && step.object === item.object
      && step.title === item.after?.title && step.quote === item.after.quote && item.quote.startsWith(step.quote))
    if (request) item.after = request.after
  }
}

export function optionalEndorsement(text: string) {
  const match = /^(?:请|于|在|之?前)*(?:可以?|自愿|建议)(?:请|于|在|之?前)*(.*)$/u.exec(text)
  return match && transfer.test(match[1]) ? match[1] : undefined
}

export function delegatedEndorsement(text: string) {
  const command = text.replace(/^(?:请|于|在|之?前|由)*(?:班长|老师|导师|学院|辅导员|指导教师)(?:负责|统一|请|于|在|之?前)*/u, '')
  return command !== text && transfer.test(command)
}
