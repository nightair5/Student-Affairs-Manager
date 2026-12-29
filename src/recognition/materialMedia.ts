import { canRoute } from './deliveryChannel'
import { singleDelivery } from './deliveryEmphasis'
import type { WithdrawalNote } from './withdrawn'
import type { ScopedAction } from './noticeScope'

// A medium pair is one requirement on one named document. It can describe
// alternatives or a count per medium, neither of which gives a total count.
const pair = /(纸质版|电子版)[ \t\u3000]*(?:以及|或者?|[和及与、])[ \t\u3000]*(纸质版|电子版)(?:[，,]?[ \t\u3000]*(?:二选一|任选其一|任选一种|各[ \t\u3000]*[一二两三四五六七八九十1-9][ \t\u3000]*份))?/u
const compact = (s: string) => s.replace(/\s+/gu, '')

export function mediaDocument(object: string) {
  if (object.length > 100 || !object.includes('纸质版') || !object.includes('电子版')) return
  const text = compact(object)
  const match = pair.exec(text)
  if (!match || match[1] === match[2]) return
  const head = text.slice(0, match.index)
  const tail = text.slice(match.index + match[0].length)
  const name = !head ? tail.replace(/^的/u, '') : !tail ? head.replace(/的$/u, '')
    : head === '（' && tail.startsWith('）') || head === '(' && tail.startsWith(')') ? tail.slice(1).replace(/^的/u, '')
    : head.endsWith('（') && tail === '）' || head.endsWith('(') && tail === ')' ? head.slice(0, -1) : ''
  if (!/^[\p{Script=Han}A-Za-z0-9]{2,36}$/u.test(name)
    || /[和与或及并各每]|纸质|电子版|是否|任选|可选|格式|无需|不交/u.test(name)) return
  return { name, phrase: match[0] }
}

export function mediaAttachment(object: string, quote: string, conditional: boolean, documentName: RegExp) {
  const spec = mediaDocument(object)
  if (!spec || documentName.exec(spec.name)?.[3] !== '' || quote.length > 500 || !compact(quote).includes(compact(object))) return
  const phrase = pair.exec(quote)?.[0]
  if (phrase && compact(phrase) === spec.phrase) return { name: spec.name, quote, conditional, format: [phrase] }
}

// Check adjacent qualifiers before treating a paper/electronic pair as final.
// A later correction calls for review, not a second guessed requirement.
export function bindMediaRequirements(
  item: ScopedAction, source: string, start: number, end: number, notes: WithdrawalNote[],
) {
  if (!canRoute(item) || item.materials.length !== 1 || item.reviewWithdrawal || item.channelReview || end - start > 380) return
  const [file] = item.materials
  if (file.choice || file.quantity) return
  const inline = file.format.length === 1 && pair.test(file.format[0])
  if (!inline && (file.format.length || !singleDelivery(item) || /电子版|纸质版/u.test(item.object))) return
  const rest = source.slice(end, end + 114)
  const field = !inline && /^[，,][ \t\u3000]*([^，,；;。！!？?\r\n]{3,48})/u.exec(rest)
  const text = field && field[1].trim()
  if (!inline) {
    if (!text) return
    const match = pair.exec(text)
    if (match?.[0] !== text || match[1] === match[2]) return
  }
  const offset = field ? field[0].length : 0
  const tail = rest.slice(offset)
  const change = /^[，,。；;]\s*((?:(?:更正|改为|变更为|现仅|只交|仅交|只需|仅需)[^，,。；;！？!?\r\n]{0,20}(?:纸质版|电子版)|(?:电子版|纸质版)(?:免交|不交|无需提交|不用交|不必提交|取消))[^，,。；;！？!?\r\n]{0,12})/u.exec(tail)
  if (change) {
    const quote = source.slice(start, end + offset + change[0].length).trim()
    notes.push({ field: '提交要求', quote, message: '纸质版和电子版的要求有变化，请核对现在需要交哪一种。' })
    item.reviewWithdrawal = { deliveryQuote: quote }
    if (inline) file.format = []
    return
  }
  const choice = /^[，,][ \t\u3000]*(?:二选一|任选其一|任选一种)(?=\s*(?:[。；;！!\r\n]|$))/u.exec(tail)
  if (choice) {
    const quote = source.slice(start, end + offset + choice[0].length).trim()
    const position = quote.indexOf(text || file.format[0])
    if (position < 0) return
    // Include a preceding opening bracket when it surrounds the phrase.
    file.format = [quote.slice(/[（(]/u.test(quote.charAt(position - 1)) ? position - 1 : position)]
    file.quote = quote
  } else if (text && /^(?:[。；;！!\r\n]|$)/u.test(tail)) {
    file.format.push(text)
    file.fieldQuotes = [...file.fieldQuotes ?? [], text]
  }
}
