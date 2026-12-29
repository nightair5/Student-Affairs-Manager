import { withdrawnEndorsement } from './formEndorsement'
import { effectiveDates } from './dateCorrection'
import { sameDeliveryVerb } from './deliveryEmphasis'
import { revisionPattern, startingDelivery } from './localActions'
import type { LocalTimeMatch } from './localTime'
import type { ScopedAction } from './noticeScope'
import { belongsWithForm } from './materialFields'
import { holdForReview } from './timingNotes'
import type { WithdrawalNote } from './withdrawn'

// Only step across clauses already attributed to this submission. Inspect
// the following clause separately so a later correction still blocks it.
export function requirementEnd(item: ScopedAction, source: string, start: number, end: number) {
  const [primary, ...attachments] = item.materials
  const spans = item.attributedFields ?? []
  // Independently named attachments may precede the action or follow
  // another task. Only positional suffixes require adjacency.
  const extra = attachments.filter(file => !spans.some(span => span.files?.includes(file)))
  const fields = new Set(primary.fieldQuotes ?? [])
  for (const file of extra) {
    if (file.choice || !file.quote.includes(file.name)) return
    if (!belongsWithForm(file.quote, primary.name)
      && (file.conditional || !/^(?:另附|须附|需附|附上|并附|请附|一并附)/u.test(file.quote))) return
    fields.add(file.quote)
  }
  let cursor = end
  while (cursor < end + 245) {
    const suffix = source.slice(cursor, end + 245)
    const gap = /^(?:[，,。；;]|\r?\n)[ \t]*/u.exec(suffix)
    const field = gap && spans.find(span => span.start === cursor + gap[0].length && span.end <= end + 245)
    if (field) {
      cursor = field.end
      continue
    }
    const part = /^[，,]([^，,。；;！!？?\r\n]+)/u.exec(suffix)
    if (!part) break
    const clause = part[1].trim()
    const counted = primary.quantity && primary.quote.endsWith(part[0].trimEnd()) && /^一式.+份$/u.test(clause)
    if (!counted && !fields.has(clause)) break
    cursor += part[0].length
  }
  if (cursor - start > 430 || extra.some(file => !source.slice(end, cursor).includes(file.quote))) return
  return cursor
}

// Distinguish a waiver for one action from a restriction on the whole
// sequence. The same document can still be due when no signature is needed.
export function restrictionAfter(source: string, start: number, cursor: number, name: string, hasFields = false) {
  const rest = /^(?:[，,]|[。；;]\s*(?=以上|上述))\s*([^，,。；;！？!?\r\n]{1,60})/u.exec(source.slice(cursor, cursor + 64))
  if (!rest) return
  const tail = rest[1].trim().replace(/^上述/u, '以上')
  const action = tail.startsWith(name) ? tail.slice(name.length) : tail.endsWith(name) ? tail.slice(0, -name.length) : tail
  const waiver = /^(?:暂不|无需|无须|不必|不用|可不|不再)(提交|上交|递交|报送|上传|交回|交付|补交|交|打印|填写|填报|(?:本人)?签字|签署|签名)(?:[至到](.{2,48}))?$/u.exec(action)
  const waived = withdrawnEndorsement(action) || waiver?.[1].replace(/^(?:本人签字|签字|签名)$/u, '签署')
  const restricted = waived
    || /^以上(?:均|都)?(?:已经|已)?(?:取消|作废|撤销)$/u.test(tail)
    || hasFields && /^(?:改为|更正为|现改为)/u.test(tail)
    || /^以上(?:时间|日期|要求).*(?:待定|暂定|取消)$/u.test(tail)
    || /^(?:以上)?(?:均|都)?(?:由)?(?:班长|学院|老师|导师|工作人员|辅导员|任课教师|指导教师)负责$/u.test(tail)
    || /^以上(?:均|都)?(?:无需|不必)(?:学生|同学|本人)(?:操作|办理|填写|交件|提交|上传)$/u.test(tail)
  if (restricted) return { quote: source.slice(start, cursor + rest[0].length).trim(), all: tail.startsWith('以上'), waived, place: waiver?.[2] }
}

const replacement = new RegExp('^(?:(?:交件|提交|上传|上交|递交|报送)?(?:截止)?(?:时间|日期))?(?:现已|现|已)?(?:'
  + revisionPattern.source + ')[：:]?$', 'u')

// A waiver can remove one part of a preparation without cancelling the
// hand-in. Only a complete, adjacent statement can override the earlier text.
function waivePreparation(item: ScopedAction, word: string, source: string, start: number, cursor: number) {
  const match = /^[，,]\s*(?:无需|无须|不必|不用|不再)(打印|(?:本人|导师|老师|指导教师)?(?:签字|签名|签署)|(?:学院)?盖章)\s*(?=$|[。；;！!\r\n])/u
    .exec(source.slice(cursor))
  if (!match) return false
  const waived = match[1].replace(/签名|签署/u, '签字')
  if (!word.replace(/签名|签署/u, '签字').replace('统一', '').includes(waived)) return false
  const quote = source.slice(start, cursor + match[0].length).trim()
  const file = item.materials[0]
  if (item.combinedVerb) {
    const remaining = word.replace(waived, '').replace(/并|本人/gu, '')
    item.combinedVerb = remaining ? remaining + '并' + item.verb : undefined
    item.title = (item.combinedVerb ?? item.verb) + item.object
  } else {
    file.format = file.format.filter(value => value !== word)
  }
  file.quote = quote
  item.quote = quote
  return true
}

export function formChanges(source: string, notes: WithdrawalNote[]) {
  // Bind in a second pass so names, copies and any attached documents
  // have been attributed before deciding where the instructions end.
  const forward = new Map<ScopedAction, { start: number; end: number; sibling?: ScopedAction; preparation?: string }>()
  function track(item: ScopedAction, start: number, end: number, sibling?: ScopedAction, preparation?: string) {
    forward.set(item, { start, end, sibling, preparation })
  }
  // A repeated hand-in can name the same form or update its destination.
  // Resolve only direct replacements, never another subject's new date.
  function revise(item: ScopedAction, piece: { text: string; end: number }, dates: LocalTimeMatch[],
    channel: ScopedAction['channel']) {
    const position = forward.get(item)
    const [prior] = item.times
    if (!position || !prior || !startingDelivery.test(item.verb) || item.reviewWithdrawal
      || dates.length !== 1 || !dates[0].hasDate || /[？?]/u.test(source.charAt(piece.end))) return false
    const [date] = dates
    const prefix = piece.text.slice(0, date.start).replace(/\s+/gu, '')
    if (!replacement.test(prefix)) return false
    const after = piece.text.slice(date.end).replace(/\s+/gu, '').replace(/^之?前/u, '')
    const place = channel?.name.replace(/\s+/gu, '')
    const predicate = place && (after.endsWith('至' + place) || after.endsWith('到' + place))
      ? after.slice(0, -place.length - 1) : after
    const delivery = startingDelivery.exec(predicate)
    if (predicate && !delivery) return false
    const quote = source.slice(position.start, piece.end).trim()
    if (delivery && (!sameDeliveryVerb(delivery[1], item.verb) || delivery[2] && delivery[2] !== item.object)) {
      item.reviewWithdrawal = { deliveryQuote: quote }
      notes.push({ field: '提交要求', quote, message: '交件要求有变，请核对新的材料和交件方式。' })
      return false
    }
    const { current } = effectiveDates(piece.text, dates, false, prior)
    const suffix = piece.text.slice(date.end).match(/^\s*(?:之前|前)/u)?.[0] ?? ''
    item.times = current.map(t => ({ ...t, rawText: t.rawText + suffix }))
    item.previousDates = [...(item.previousDates ?? []), prior.rawText.replace(/\s*(?:之前|前)$/u, '')]
    item.quote = quote
    if (channel) item.channel = channel
    position.end = piece.end
    return true
  }
  function parallelWaiver(item: ScopedAction) {
    const position = forward.get(item)
    return position?.sibling && restrictionAfter(source, position.start, position.end, item.object)?.waived
  }
  function checkTail(item: ScopedAction, index: number, items: ScopedAction[]) {
    const position = forward.get(item)
    if (!position || !item.materials.length) return
    const sibling = position.sibling && items[index - 1] === position.sibling ? position.sibling : undefined
    const priorIndex = index - (sibling ? 2 : 1)
    if (item.previousDates?.length && item.after) {
      const earlier = items[priorIndex]?.times[0]
      const current = item.times[0]
      if (!current?.normalizedValue || earlier?.normalizedValue && (earlier.normalizedValue >= current.normalizedValue
        || earlier.normalizedValue.slice(0, 10) === current.normalizedValue.slice(0, 10) && (!current.hasClock || !earlier.hasClock))) {
        item.times = item.times.map(holdForReview)
        item.reviewWithdrawal = { deliveryQuote: item.quote }
        notes.push({ field: '提交要求', quote: item.quote, message: '新期限与前一步或改期方向有冲突，请核对后再选择。' })
      }
    }
    const { start, end } = position
    const cursor = requirementEnd(item, source, start, end) ?? end
    if (position.preparation && waivePreparation(item, position.preparation, source, start, cursor)) return
    const limit = restrictionAfter(source, start, cursor, item.object, cursor > end)
    if (!limit) return
    const { quote, all, waived } = limit
    const steps = sibling ? [item, sibling] : [item]
    let link = item.after
    for (let i = priorIndex; i >= 0 && link; i--) {
      const current = items[i]
      if (current.quote !== link.quote || current.title !== link.title || current.object !== item.object) break
      steps.push(current)
      link = current.after
    }
    const candidates = limit.place ? steps.filter(step => step.channel?.name === limit.place) : steps
    const combined = !all && (waived === '签署' || waived === '打印') && candidates.find(step =>
      step.combinedVerb === '打印并签署' || step.combinedVerb === '签署并打印')
    if (combined) {
      const title = combined.title
      combined.verb = waived === '签署' ? '打印' : '签署'
      combined.combinedVerb = undefined
      combined.title = combined.verb + combined.object
      combined.contextQuote = quote
      if (waived === '签署') combined.materials[0].format = combined.materials[0].format.filter(f => !f.startsWith('手写'))
      for (const step of steps) {
        if (step.after?.title === title && step.after.quote === combined.quote) step.after.title = combined.title
      }
      return
    }
    const target = !waived ? item : candidates.find(step => sameDeliveryVerb(waived, step.verb))
      ?? (waived === '提交' ? candidates.find(step => startingDelivery.test(step.verb)) : undefined)
    if (!target) return
    const message = all ? '请核对这组步骤是否仍适用以及由谁办理。' : '请核对是否仍须“' + target.title + '”。'
    notes.push({ field: '提交要求', quote, message })
    for (const step of all ? steps : [target]) step.reviewWithdrawal = { deliveryQuote: quote }
    // A waived intermediate step cannot remain a mandatory prerequisite.
    if (!all) for (const step of steps) {
      if (step.after?.title === target.title && step.after.quote === target.quote) step.after = target.after
    }
  }
  return { revise, track, checkTail, parallelWaiver, isParallel: (item: ScopedAction) => !!forward.get(item)?.sibling,
    isStep: (item: ScopedAction) => forward.has(item) }
}
