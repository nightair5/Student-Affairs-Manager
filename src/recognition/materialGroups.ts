import { choiceSuffix } from './linkedActions'
import { optionalPattern } from './localActions'

// Hide only complete file-format expressions while finding boundaries.
// Spaces preserve UTF-16 offsets so every quote and date still uses the source.
const extension = /(?:PDF|DOCX?|PPTX?|ZIP|JPE?G|PNG)/u.source
const separator = /(?:或者?|以及|[和及与、／/])/u.source
const space = /[ \t\u3000]*/u.source
const more = space + '(?:' + separator + '|[，,])' + space + extension
const bracket = '[（(]' + space + extension + '(?:' + more + '){0,9}(?:格式)?'
  + '(?:[，,]?' + space + '(?:二选一|任选其一|任选一种))?' + space + '[）)]的?'
const prefix = '(?<![A-Za-z0-9])' + extension + '(?:' + space + separator + space + extension + '){0,9}格式的?'
const formatNote = new RegExp(bracket + '|' + prefix, 'giu')

export function maskFormats(value: string) {
  return value.replace(formatNote, part => ' '.repeat(part.length))
}

export function materialName(value: string) {
  return value.replace(formatNote, '').trim()
}

export function splitMaterials(value: string, delimiter = /[、和及]|(?<!参)与/gu) {
  const parts: string[] = []
  let from = 0
  for (const match of maskFormats(value).matchAll(delimiter)) {
    parts.push(value.slice(from, match.index))
    from = match.index + match[0].length
  }
  return [...parts, value.slice(from)]
}

// “任选一项” specifies a count. “自愿附上” changes whether the group is needed.
export function voluntaryMaterial(text: string) {
  return optionalPattern.test(text.replace(/二选一|三选一|任选其一|任选一项|任选一种/gu, ''))
}

// Keep a comma inside an explicit group with the group. Ordinary commas,
// sentence and line breaks still delimit instructions at their original offsets.
export const noticeClause = /(?:[（(][^()（）,，;；。！!？?\r\n]{2,100}[，,][ \t]*(?:二选一|三选一|任选其一|任选一项|任选一种)[ \t]*[）)]|[^，,；;。！!？?\r\n])+/gu

// An immediately following count may be separated from the list by a comma.
// The caller already checked that a delivery precedes this clause.
export function adjacentOptions(text: string, source: string, start: number, end: number) {
  const count = /^[，,][ \t]*(二选一|三选一|任选其一|任选一项|任选一种)(?=$|[\s，,；;。！!？?])/u.exec(source.slice(end, end + 24))
  if (!count && !choiceSuffix.test(text)) return
  const names = text.replace(/^(?:可选|自愿|按需)(?:提供)?/u, '')
  if (!/(?:或者?|[和及与、])/u.test(names)) return
  return {
    value: names + (count?.[1] ?? ''), quote: source.slice(start, end + (count?.[0].length ?? 0)).trim(),
    optional: voluntaryMaterial(text),
  }
}

interface MaterialPart { value: string; quote: string }

const join = /[、和及与]/u
const group = /[（(]([^()（）]{2,110})[）)]/gu
const compact = (value: string) => value.replace(/\s+/gu, '')

/** Only peel off a complete list member. A note such as 照片（白底）
 * or a format choice such as （PDF或DOC）论文 qualifies the adjacent noun. */
export function materialParts(object: string, quote: string, recognized: (name: string) => boolean): MaterialPart[] {
  const ordinary = (value: string) => ({ value, quote })
  if (!/[（(]/u.test(object)) return [ordinary(object)]
  const parts: MaterialPart[] = []
  const source = [...maskFormats(quote).matchAll(group)].map(m => quote.slice(m.index, m.index + m[0].length))
  let start = 0
  for (const match of maskFormats(object).matchAll(group)) {
    const end = match.index + match[0].length
    if (match.index && !join.test(object[match.index - 1]) || end < object.length && !join.test(object[end])) continue
    const raw = object.slice(match.index, end)
    const inner = compact(match[1])
    const names = inner.replace(choiceSuffix, '').replace(/[,，]$/u, '')
    if (!names.includes('或') && names === inner) continue
    const options = names.split(/或者?|[、和及与]/u)
    if (options.length < 2 || options.some(name => !name || !recognized(name))) continue
    const original = source.find(entry => compact(entry) === compact(raw))
    if (!original) continue
    if (match.index > start) parts.push(ordinary(object.slice(start, match.index - 1)))
    const value = compact(raw.slice(1, -1))
    const count = choiceSuffix.exec(inner)?.[0] ?? ''
    parts.push({ value: value.slice(0, value.length - count.length).replace(/[,，]$/u, '') + count, quote: original })
    start = end + 1
  }
  if (start < object.length) parts.push(ordinary(object.slice(start)))
  return parts
}
