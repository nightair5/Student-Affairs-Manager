import { canRoute, deliveryRoute } from './deliveryChannel'
import { conditionPattern, readAction } from './localActions'
import type { LocalTimeMatch } from './localTime'
import { deadlineSubject } from './materialDeadline'

// Only expand the abbreviated predicate before a whole form name. In
// 填报名表, 报 belongs to 报名表. In 填报志愿表 it belongs to 填报.
const shortForm = /^(选?)填(?:好)?(问卷|(?:报名|(?![报写补空充])[\p{Script=Han}A-Za-z0-9])[\p{Script=Han}A-Za-z0-9]{0,24}(?:表单?|问卷))$/u
const prefix = /^(?:请|另|于|在|之?前|务必|必须|须|应|需|可以?|自愿)*/u
const reversed = /^(.{2,30}?)(?:(?:为)?选交(?:材料)?|[（(]选交[）)])$/u

export function deliveryWording(body: string, times: LocalTimeMatch[], punctuation: string, documentName: RegExp) {
  if (body.length > 150 || body.includes('@') || times.length > 2 || !/交|上传|报送|填/u.test(body)) return
  // Mask spans only for reading the predicate. The original times and
  // evidence, including proposals or conflicting dates, stay untouched.
  const raw = times.reduceRight((s, t) => s.slice(0, t.start) + '@' + s.slice(t.end), body).replace(/\s+/gu, '')
  const clean = raw.replace(/^请问/u, '').replace(/[吗么呢]$/u, '').replace(/^(请)?(?:是否|能否|可否)/u, '$1')
    .replace(/是否(?=截止|期限)/u, '')
  const question = raw !== clean || /[？?]/u.test(punctuation)
  const field = clean.replace(/[（(](@(?:截止|之?前))[)）]$/u, '$1')
    .replace(/暂定(?:为|于)?(?=@)/u, '').replace(/@或者?@$/u, '@')
  const subject = times.length ? deadlineSubject(field) : undefined
  if (times.length > 1 && !subject) return
  const text = subject ?? clean.replace('@', '')
  const route = deliveryRoute(text, text)
  const head = prefix.exec(route.text)?.[0] ?? ''
  const command = route.text.slice(head.length).replace(/^选交材料(?:为|[：:])/u, '选交')
  const form = shortForm.exec(command)
  const inverse = reversed.exec(command)
  const direct = inverse && readAction(inverse[1], false)
  if (direct && (!canRoute(direct) || direct.title !== inverse?.[1])) return
  const optional = !!inverse || /^(?:选交|选填)/u.test(command) || /自愿|可/u.test(head)
  if (!subject && !optional && !question && !form) return
  const request = inverse ? direct?.title ?? '交' + inverse[1] : form ? '填写' + form[2] : command.replace(/^选(?=交|填)/u, '')
  const action = readAction(request, false)
  if (!action || !canRoute(action) && action.verb !== '填写' || /^(?:材料|附件|文件)$/u.test(action.object)) return
  if (action.title !== request && !(conditionPattern.test(route.text) && request.endsWith(action.title))) return
  const parts = documentName.exec(action.object)
  // A direct 选交 instruction is optional even when the object isn't a
  // recognised file type. This does not turn it into a material record.
  if ((!parts || parts[3]) && !/^选交/u.test(command)) return
  if (/(?:是否|需不需要|的同学|的学生)/u.test(action.object)) return
  return { route: { ...route, text: head + request }, optional, question }
}
