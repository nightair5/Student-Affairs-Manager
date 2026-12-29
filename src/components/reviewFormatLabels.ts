import type { MaterialSuggestionV2 } from '../recognition/types'

const extension = /\b(?:PDF|DOCX?|PPTX?|ZIP|JPE?G|PNG)\b/iu.source
const tokens = new RegExp(extension, 'giu')
const file = new RegExp('^' + extension + '$', 'iu')
const join = /[ \t]*(?:或者?|以及|[和及与、，,])[ \t]*/u.source
const combination = new RegExp(extension + '(?:' + join + extension + '){1,9}'
  + /(?:[，,]?[ \t]*(?:二选一|任选其一|任选一项|任选一种))?/u.source, 'giu')
const lead = /(?:^|提交|上传|上交|递交|交付|报送|另附|[和与及、，,：:（(])$/u

function owns(quote: string, match: RegExpExecArray, name: string) {
  if (!name || !quote.includes(name) || quote.indexOf(name) !== quote.lastIndexOf(name)) return false
  const before = quote.slice(0, match.index).trimEnd()
  const after = quote.slice(match.index + match[0].length).trimStart()
  if (/[（(]$/u.test(before) && /^(?:格式)?[）)]/u.test(after)) {
    const owner = before.slice(0, -1).trimEnd()
    return owner.endsWith(name) && lead.test(owner.slice(0, -name.length).trimEnd())
  }
  return lead.test(before) && /^格式/u.test(after)
    && after.replace(/^格式的?\s*/u, '').replace(/[。；;]$/u, '') === name
}

// A list of extensions alone says nothing about whether one or all are needed.
// Only quote a single verbatim phrase tied to this material in the saved source.
export function reviewFormatLabels(
  material: Pick<MaterialSuggestionV2, 'name' | 'formatRequirements' | 'evidenceIds'>,
  evidence: readonly { id: string; quote: string }[], source: string,
) {
  const { name, formatRequirements: formats, evidenceIds } = material
  const extensions = formats.filter(value => file.test(value))
  if (extensions.length < 2) return formats
  const label = extensions.length === formats.length ? '格式涉及 ' : ''
  const fallback = [label + formats.join('、') + '（请核对原文）']
  if (!label || !source) return fallback
  const quotes = evidence.filter(entry => evidenceIds.includes(entry.id)).map(entry => entry.quote)
  if (quotes.length !== evidenceIds.length || quotes.some(text => !source.includes(text) || /改为|改成|更正|取消|不再/u.test(text))) return fallback
  const spans = quotes.flatMap(quote => [...quote.matchAll(combination)].map(match => ({ quote, match })))
  if (spans.length !== 1) return fallback
  const [{ quote, match }] = spans
  const phrase = match[0]
  const start = source.indexOf(quote)
  if (start !== source.lastIndexOf(quote) || quotes.some(text => text !== quote && text.match(tokens))
    || start > 0 && !/[\s，,；;。！!？?]/u.test(source[start - 1])
    || !/^(?:$|[\s，,；;。！!？?])/u.test(source.slice(start + quote.length))
    || !owns(quote, match, name) || !/或|和|与|及|二选一|任选/u.test(phrase)
    || phrase.match(tokens)?.join('|').toUpperCase() !== formats.join('|').toUpperCase()) return fallback
  return ['原文“' + phrase + '”']
}
