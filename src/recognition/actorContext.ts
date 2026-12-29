import { noticeActor, roleHeading, type NoticeActor } from './noticeActor'

export interface ReplyLead { text: string; breakBefore: string; actor: NoticeActor }

interface Scope extends NoticeActor {
  heading?: boolean
  reset?: boolean
  roleQuote?: string
}

type Origin = { role: NoticeActor['role']; quote: string }
const marker = /^(?:[-*•●▪◦①-⑳]|[一二三四五六七八九十\d０-９]{1,3}[、.．）)]|[（(][一二三四五六七八九十\d０-９]{1,3}[）)])/u
// Distinguish the level of a marked heading from its own numbered children.
function level(line: string) {
  const token = marker.exec(line)?.[0]
  return token?.normalize('NFKC').replace(/[一二三四五六七八九十]+/u, '中').replace(/\d+/u, '#').replace(/[、.]/u, '.')
}
const boundary = /[。！？!?；;\r\n]/u

// Only inspect a prefix present in both the original clause and parser input.
// Never rewrite the source, remove an interior number or strip a second prefix.
export function audienceText(text: string, line = text) {
  const prefix = marker.exec(line)?.[0]
  return prefix && text.startsWith(prefix) ? text.slice(prefix.length).trimStart() : text
}

// A bare second staff action needs a conjunction or a clear administrative
// handoff. A new directive to the reader should never be swallowed.
function staffContinuation(separator: string, text: string) {
  if (/^(?:并)?(?:请|务必|记得|麻烦|大家|各位|同学)/u.test(text)) return false
  return /并/u.test(separator) || /^(?:并|随后|统一|再|负责)/u.test(text)
    || /^(?:于|在|之前|前)*(?:提交|上传|发送|公布|公示|汇总|整理).{0,14}(?:汇总表|名单|评审记录|通知|评语表)$/u.test(text)
}

/** A heading governs only the following list. A clause-level actor lasts
 * only within a sentence. Preserve its own quote instead of joining previous
 * tasks, materials and dates to every new item in the same list. */
export function actorContext() {
  let heading: (Origin & { level?: string; plain?: boolean }) | undefined
  let prior: Origin | undefined
  return (text: string, line: string, separator: string, bullet: boolean,
    replyLead?: ReplyLead): Scope => {
    // Only the role and list position come from the question. The reply
    // retains its own command text and therefore its own deadline.
    const command = line
    if (replyLead) {
      line = replyLead.text.trim()
      separator = replyLead.breakBefore
    }
    const newline = /[\r\n]/u.test(separator)
    const headingText = audienceText(line)
    const entry = bullet || headingText !== line
    const newTopic = /^(?:另一(?:条|个)通知|其他事项|另有通知)/u.test(headingText)
    const markerLevel = entry ? level(line) : undefined
    const plainLine = !entry && !!heading?.plain && newline
    if (newTopic || markerLevel && markerLevel === heading?.level
      || newline && (!entry && !plainLine || /\n\s*\n/u.test(separator))) heading = undefined
    if (heading && !plainLine) heading.plain = false
    const role = roleHeading(headingText)
    if (role) {
      prior = { role, quote: line }
      // "1. 入围团队，..." introduces this item, not the next numbered one.
      if (/[：:]$/u.test(line)) heading = { ...prior, level: markerLevel, plain: true }
      else if (!entry) heading = prior
      return { role, text, heading: true, reset: true }
    }
    const split = entry || boundary.test(separator)
    if (split) prior = undefined
    const base = (entry || plainLine) && newline ? heading : prior
    let actor = noticeActor(audienceText(text, line))
    if (replyLead && actor.role === 'unspecified' && replyLead.actor.role !== 'unspecified') {
      actor = { ...replyLead.actor, text }
    }
    if (actor.role !== 'unspecified') {
      if (plainLine) heading = undefined
      prior = { role: actor.role, quote: actor.mention && (line.includes(actor.mention) || command.includes(actor.mention)) ? actor.mention : line }
      return { ...actor, reset: split || actor.role === 'students' || !!base }
    }
    const listed = !!heading && (entry || plainLine) && newline
    const adjacent = /^[，,]\s*$/u.test(separator) || /并/u.test(separator)
    if (base && (listed || adjacent) && !newTopic
      && (listed || base.role !== 'staff' || staffContinuation(separator, text))) {
      prior = base
      return { role: base.role, roleQuote: base.quote, text, reset: split }
    }
    prior = undefined
    return { role: 'unspecified', text, reset: split }
  }
}
