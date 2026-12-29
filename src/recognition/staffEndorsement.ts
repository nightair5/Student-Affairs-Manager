import type { ScopedAction } from './noticeScope'
import { holdForReview } from './timingNotes'
import { canPassForm } from './orderedActions'
import { endingFill, startingDelivery } from './localActions'

type DateMatch = ScopedAction['times'][number]
type Signature = { origin: ScopedAction; quote: string; date: DateMatch; end: number; ambiguous: boolean }

export function datedSignature(origin: ScopedAction, text: string, dates: DateMatch[], quote: string, end: number): Signature | undefined {
  // A staff member's deadline is evidence about the form. It must not be
  // used for a student task or as the base date for an isolated clock.
  if (dates.length !== 1 || !dates[0].hasDate || !endingFill.test(origin.verb) || !canPassForm(origin, false)) return
  const sign = /^(?:于|在|之?前)*(经|由|请)?(?:(?:指导教师|导师|老师)(?:统一)?(?:签字(?:确认)?|签名|签署)|学院(?:统一)?盖章)$/u.exec(text)
  if (!sign) return
  return { origin, quote, date: dates[0], end, ambiguous: !sign[1] }
}

// The subject must precede an actual delivery predicate. Do not remove
// 本人 from the name of a document, or replace a named hand-in by another.
export function studentDelivery(text: string) {
  const match = /^(?:于|在|之?前)*(?:请(?:同学们?|学生)?|由(?:学生|本人)|本人|学生|同学们?)(?:于|在|之?前)*(.+)$/u.exec(text)
  if (match && startingDelivery.test(match[1])) return match[1]
}

function outOfOrder(first: DateMatch | undefined, second: DateMatch | undefined) {
  if (!first?.normalizedValue || !second?.normalizedValue) return false
  if (first.normalizedValue.slice(0, 10) !== second.normalizedValue.slice(0, 10)) return first.normalizedValue > second.normalizedValue
  return first.hasClock && second.hasClock && first.normalizedValue > second.normalizedValue
}

// Bind once after revisions and waivers. If a separate hand-in could not be
// established, the original form is still the evidence-backed owner.
export function signatureRequirements() {
  const claims = new Map<Signature, { item: ScopedAction; checkActor: boolean } | undefined>()
  function remember(sign: Signature) { claims.set(sign, undefined) }
  function bind(sign: Signature, item: ScopedAction, explicitActor: boolean) {
    claims.set(sign, { item, checkActor: sign.ambiguous && !explicitActor })
    item.materials[0].format.push(sign.quote)
  }
  function check(checks: Map<ScopedAction, string>) {
    for (const [sign, claim] of claims) {
      if (!claim) {
        const file = sign.origin.materials[0]
        if (file?.name === sign.origin.object) {
          file.format.push(sign.quote)
          file.fieldQuotes = [...(file.fieldQuotes ?? []), sign.quote]
        }
        continue
      }
      const { item, checkActor } = claim
      if (checkActor) {
        item.inferred = true
        checks.set(item, '请核对签字或盖章后是否由你交件。')
      }
      if (!item.materials[0]?.format.includes(sign.quote)) continue
      if (outOfOrder(sign.origin.times[0], sign.date) || outOfOrder(sign.date, item.times[0])) {
        item.times = item.times.map(holdForReview)
        checks.set(item, '签章时间与填写或交件时间的先后有冲突，请核对后再选择。')
      }
    }
  }
  return { remember, bind, check }
}
