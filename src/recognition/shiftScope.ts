import type { LocalAction } from './localActions'
import type { LocalTimeMatch } from './localTime'

interface Clause {
  start: number
  end: number
  text: string
  breakBefore: string
}

interface Response {
  action: LocalAction
  form?: string
}

const schedule = '(?:值班|班次|班|排班|岗位|场次|时段|课程|课次|课)'
const change = '(?:(?:调换|互换|交换|更换|调整|调|换)(?:过|了)?' + schedule + '|' + schedule + '(?:调换|互换|交换|更换|调整|变更))'
const audience = new RegExp('^(?:仅限|只限|仅对|只处理|请)?(?:(?:跟|和|与)(?:其他)?同学)?(?:已|曾|未|没|没有)?(?:完成|办理)?'
  + change + '(?:的(?:同学|学生|人员|人)?|者|人员|同学|学生)[：:]?', 'u')
const request = /^(?:请|应|需|须|务必|于|最晚|在(?=前)|之前|前|记得)*(?:(?:在|到|去)([\p{Script=Han}A-Za-z0-9]{0,16}表)(?:里|中|上)?)?(确认|核对|点一下|点击)((?:新的?|原来?的?|本人(?:的)?|调整后(?:的)?)?(?:班次|时段|岗位|场次|课次|排班|上课时间|值班时间|安排))(?:哈|哦|啦)?$/u

function response(text: string): Response | 'exempt' | undefined {
  const role = audience.exec(text) ?? /^(?:没|未|没有)(?:换|调换)(?:的(?:人|同学|学生)?|者)/u.exec(text)
  if (!role) return
  const body = text.slice(role[0].length)
  if (/^可(?:以)?不/u.test(body) && request.test(body.replace(/^可(?:以)?不/u, ''))) return 'exempt'
  const matched = request.exec(body)
  if (!matched) return
  const [, form, verb, object] = matched
  const named = form && !/找到|打开|群里|表里|填写|点击|确认|提交/u.test(form) ? form : undefined
  return { form: named, action: { kind: 'task', verb: verb === '点一下' ? '点' : verb, object, title: verb + object } }
}

/** A form is where the response happens. Do not infer a title for an unnamed
 * form, or turn the change which qualifies the audience into another task. */
export function bindShiftResponses<T extends Clause>(source: string, pieces: T[],
  readTimes: (value: string) => LocalTimeMatch[], withoutTimes: (value: string, times: LocalTimeMatch[]) => string) {
  const result: Array<T & { response?: Response }> = []
  for (let i = 0; i < pieces.length; i++) {
    const first = pieces[i]
    if (!/调|换|变更|截止/u.test(first.text)) { result.push(first); continue }
    let subject = ''
    let deadline = false
    let parsed: ReturnType<typeof response>
    let end = i
    // A standalone audience and a single date header may occur in either
    // order. Both must be contiguous with this action, in the same sentence.
    for (; end <= i + 2 && end < pieces.length; end++) {
      const current = pieces[end]
      if (end > i && (!/^[，,][ \t]*$/u.test(current.breakBefore) || current.end - first.start > 450)) break
      const times = readTimes(current.text)
      if (deadline && times.length) break
      const text = withoutTimes(current.text, times)
      if (times.length === 1 && /^(?:截止|截止时间[：:]?|最晚截止)$/u.test(text)) {
        deadline = true
        continue
      }
      if (!subject && !times.length && audience.exec(text)?.[0] === text) {
        subject = text
        continue
      }
      parsed = response(subject + text)
      break
    }
    if (!parsed) { result.push(first); continue }
    i = end
    if (parsed !== 'exempt') {
      result.push({ ...first, end: pieces[end].end, text: source.slice(first.start, pieces[end].end), response: parsed })
    }
  }
  return result
}
