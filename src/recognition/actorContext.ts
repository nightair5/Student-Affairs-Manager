import { noticeActor, roleHeading, type NoticeActor } from './noticeActor'

interface Scope extends NoticeActor {
  heading?: boolean
  reset?: boolean
  roleQuote?: string
}

type Origin = { role: NoticeActor['role']; quote: string }
const marker = /^(?:[-*•]|\d+[、.]|[（(]\d+[）)])\s*/u
const boundary = /[。！？!?；;\r\n]/u

// A bare second staff action needs a conjunction or a clear administrative
// handoff. A new directive to the reader should never be swallowed.
function staffContinuation(separator: string, text: string) {
  if (/^(?:并)?(?:请|务必|记得|麻烦|大家|各位|同学)/u.test(text)) return false
  return /并/u.test(separator) || /^(?:并|随后|统一|再)/u.test(text)
    || /^(?:于|在|之前|前)*(?:提交|上传|发送|公布|公示|汇总|整理).{0,14}(?:汇总表|名单|评审记录|通知|评语表)$/u.test(text)
}

/** A heading governs only the following list. A clause-level actor lasts
 * only within a sentence. Preserve its own quote instead of joining previous
 * tasks, materials and dates to every new item in the same list. */
export function actorContext() {
  let heading: Origin | undefined
  let prior: Origin | undefined
  return (text: string, line: string, separator: string, bullet: boolean): Scope => {
    const newline = /[\r\n]/u.test(separator)
    const role = roleHeading(line)
    if (role) {
      heading = { role, quote: line }
      prior = heading
      return { role, text, heading: true, reset: true }
    }
    const split = boundary.test(separator)
    if (split) prior = undefined
    if (newline && (!bullet || /\n\s*\n/u.test(separator))) heading = undefined
    const base = bullet && newline ? heading : prior
    const actor = noticeActor(bullet ? text.replace(marker, '') : text)
    if (actor.role !== 'unspecified') {
      prior = { role: actor.role, quote: actor.mention && line.includes(actor.mention) ? actor.mention : line }
      return { ...actor, reset: split || actor.role === 'students' || !!base }
    }
    const listed = !!heading && bullet && newline
    const adjacent = /^[，,]\s*$/u.test(separator) || /并/u.test(separator)
    if (base && (listed || adjacent) && !/^(?:另一(?:条|个)通知|其他事项|另有通知)/u.test(text)
      && (listed || base.role !== 'staff' || staffContinuation(separator, text))) {
      prior = base
      return { role: base.role, roleQuote: base.quote, text, reset: split }
    }
    prior = undefined
    return { role: 'unspecified', text, reset: split }
  }
}
