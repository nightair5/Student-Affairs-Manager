import { isBackground, optionalPattern } from './localActions'
import type { LocalTimeMatch } from './localTime'

const acceptance = /^(?:本次)?申请受理(?:至|到|截止(?:时间)?(?:为|至|是|[：:])?)(?:前)?$/u
const closed = /^(?:本次)?申请(?:已(?:经)?截止|(?:已经?)?(?:暂停|暂不|不再|停止|尚未)(?:接受|受理|开放)(?:至|到|申请)?|受理时间另行通知)$/u
const opening = /^([\p{Script=Han}A-Za-z0-9]{2,28}申请)(?:所需)?材料(?:清单)?(?:(?:包括|为|有|含|如下)[：:]?|[：:])(.+)$/u
const generic = /^(?:本次|该项|此次|相关|本项|本轮|这个|以下|各类|其他|学生|项目|个人|本项目|通知|大家|同学|所有|具体)申请$/u

/** Resolve an otherwise anonymous acceptance deadline only within a single
 * named application and its uninterrupted list. Never use a page title or the
 * last action as a substitute for the applicant's stated purpose. */
export function applicationAt<M extends { name: string; conditional: boolean }>(
  source: string, piece: { start: number; end: number }, text: string, times: LocalTimeMatch[],
  materialList: (text: string, quote: string) => M[], artifact: RegExp,
) {
  if (closed.test(text)) return null
  if (!acceptance.test(text)) return undefined
  if (times.length !== 1 || times[0].needsConfirmation || !times[0].normalizedValue) return null
  const { start, end } = piece
  const next = source.slice(end, end + 80).match(/^[，,；;。][ \t]*([^，,；;。！？!?\r\n]+)/u)?.[1]
  if (next && isBackground(next) && /^(?:现已?|已|本次|该|此|以上|上述|本)?(?:取消(?:本次)?申请|申请(?:已)?取消|通知(?:已)?作废|仅供参考)/u.test(next)) return null
  const preceding = source.slice(Math.max(0, start - 500), start)
  const paragraph = preceding.slice(Math.max(preceding.lastIndexOf('\n'), preceding.lastIndexOf('\r')) + 1)
  if (paragraph.length + end - start > 500 || !/^[^！？!?]+[。，,；;]\s*$/u.test(paragraph)) return null
  if (paragraph.replace(/\s+/gu, '').match(/申请(?:所需)?材料/gu)?.length !== 1) return null
  const parts = paragraph.split(/[。，,；;]/u).map(part => part.trim()).filter(Boolean)
  if (!parts.length || parts.length > 4 || parts.some(isBackground)) return null
  const first = parts[0].replace(/\s+/gu, '')
  const match = opening.exec(first)
  if (!match || generic.test(match[1]) || /(?:申请|[和与或及]|仅供|参考|模板|示例|取消|暂停|无需|不得|不再|未开放)/u.test(match[1].slice(0, -2))) return null
  const materials = materialList(first, parts[0])
  const valid = (name: string) => artifact.test(name) && !/(?:参考|[详参]?见附件|见通知|示例|样例|模板|另行|未定|待定)/u.test(name)
  if (!materials.length || materials.some(m => !first.includes(m.name) || !valid(m.name))) return null
  for (const quote of parts.slice(1)) {
    const line = quote.replace(/\s+/gu, '')
    if (!optionalPattern.test(line) || !/(?:可选|不作强制要求|由申请人自愿附上|有就放)$/u.test(line)) return null
    const optional = materialList(line, quote)
    if (!optional.length || optional.some(m => !m.conditional || !line.includes(m.name) || !valid(m.name))) return null
    materials.push(...optional)
  }
  return { subject: match[1], start: start - paragraph.length, materials }
}
