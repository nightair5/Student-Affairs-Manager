import type { ScopedAction } from './noticeScope'

const submit = /^(?:交|提交|上交|递交)$/u
export function sameDeliveryVerb(left: string, right: string) {
  return left === right || submit.test(left) && submit.test(right)
}

export function singleDelivery(item: ScopedAction) {
  return item.kind === 'task' && !item.conditional && !item.optional && !item.inferred
    && !item.after && !item.roleQuote && !item.previousDates?.length && item.times.length <= 1
    && item.materials.length === 1 && item.materials[0].name === item.object && !item.materials[0].conditional
}

export function citeDelivery(item: ScopedAction, quote: string) {
  item.quote = quote
  item.materials[0].quote = quote
}

export function questionDelivery(item: ScopedAction, quote: string) {
  citeDelivery(item, quote)
  item.reviewWithdrawal = { deliveryQuote: quote }
  return { quote, field: '提交要求' as const, message: '通知在询问“' + item.title + '”的要求，请核对后再选择。' }
}

// Keep the raw wording. Action parsing can already have removed 另、重新
// or a destination by the time two actions have the same object and verb.
const emphasis = /^(?:请)?(是否)?(?:必须|务必|必|不得不|不能不|不可以?不)(提交|上交|递交|交付|上传|报送|交(?!流|换))(.{1,45})$/u
const reversed = /^(.{1,45}?)(是否)?(?:必须|务必|必|不得不|不能不|不可以?不)(提交|上交|递交|交付|上传|报送|交)$/u

export function deliveryEmphasis(line: string, punctuation?: string) {
  const text = line.replace(/\s+/gu, '')
  if (text.length > 60 || /^(?:请|还请|务必|必须|须|需)?(?:回复|告知|核对|确认(?!表|单|书)|询问|请问|答复)/u.test(text)) return
  const body = text.replace(/[吗么]$/u, '')
  const questioned = body !== text || punctuation === '？' || punctuation === '?'
  const direct = emphasis.exec(body)
  if (direct) return { verb: direct[2], object: direct[3], question: questioned || !!direct[1] }
  const inverse = reversed.exec(body)
  if (inverse) return { verb: inverse[3], object: inverse[1], question: questioned || !!inverse[2] }
}

export function repeatsDelivery(item: ScopedAction, reminder: ReturnType<typeof deliveryEmphasis>) {
  if (!reminder || !singleDelivery(item) || item.channel || item.channelReview || item.reviewWithdrawal
    || reminder.object !== item.object || !sameDeliveryVerb(item.verb, reminder.verb)) return false
  const raw = item.quote.replace(/\s+/gu, '')
  const when = item.times[0]?.rawText.replace(/\s+/gu, '')
  const request = when ? raw.replace(when, '') : raw
  return request.replace(/^(?:请)?(?:务必|必须)?(?:于|在)?(?:之前|前)?/u, '') === item.verb + item.object
    || request === item.object + item.verb
}
