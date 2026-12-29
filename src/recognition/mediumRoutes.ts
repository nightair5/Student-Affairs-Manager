import { canRoute, labeledRoute } from './deliveryChannel'
import { formattedFile } from './materialDeadline'
import { singleDelivery } from './deliveryEmphasis'
import type { ScopedAction } from './noticeScope'
import type { WithdrawalNote } from './withdrawn'

const compact = (value: string) => value.replace(/[ \t\u3000]/gu, '').replace(/,/gu, '，')

// Resolve only actual routing clauses. A direct “只交电子版” without
// a destination remains an independent request.
function fragment(item: ScopedAction) {
  if (!canRoute(item) || item.materials.length) return false
  const subject = formattedFile(item.object)?.name ?? item.object
  if ((item.channel || item.channelReview || /(?:上传|发送|交|发)[至到给]/u.test(item.quote))
    && /^(?:或(?:者)?|另)?(?:纸质版|电子版)(?:一式[\d一二两三四五六七八九十]+份|请|须|需|可选?|自愿|原定)?$/u.test(subject)) return true
  const head = /^(?:纸质版|电子版)(?:请|须|需|可)?(?:交|提交|上传|发送|发)([给至到]?)/u.exec(compact(item.quote))
  return !!head && (!!head[1] || !!labeledRoute('提交渠道：' + item.object)?.name)
}

function clearDeadline(item: ScopedAction) {
  const [time] = item.times
  return !time || item.times.length === 1 && time.hasDate && time.normalizedValue && !time.needsConfirmation
    && !time.isRangeEnd && !time.proposed && /前$/u.test(time.rawText)
}

function destination(item: ScopedAction) {
  if (!item.channel || item.channel.quote !== item.quote || !clearDeadline(item)
    || item.optional || item.conditional || item.inferred || item.after || item.roleQuote || item.previousDates?.length
    || item.reviewWithdrawal || item.channelReview || !/^(?:纸质版|电子版)$/u.test(item.object)) return false
  const channel = compact(item.channel.name)
  const text = compact(item.quote)
  if (/[和与或及、]/u.test(channel) || !text.endsWith(channel)) return false
  const head = text.slice(0, -channel.length)
  const route = item.times.length ? head.replace(compact(item.times[0].rawText), '@') : head
  const predicate = route.replace(/^(?:[于在]?@)?(?:纸质版|电子版)(?:[于在]?@)?/u, '')
  return item.object === '纸质版' ? /^(?:提|上|递)?交[至到]$/u.test(predicate)
    : /^(?:上传|发送|发|提交|交)[至到]$/u.test(predicate)
}

// An exact request followed by two independent routes shares only its name
// and, if both routes omit it, the date on the request itself.
function separate(owner: ScopedAction, routes: ScopedAction[], requested: (item: ScopedAction) => boolean) {
  const [first, second] = routes
  if (routes.length !== 2 || !routes.every(destination)
    || first.object === second.object || first.channel?.name === second.channel?.name
    || !singleDelivery(owner) || !requested(owner)
    || owner.channel || owner.combinedVerb || !clearDeadline(owner)
    || owner.materials[0].format.length || owner.materials[0].naming?.length || owner.materials[0].channel
    || /纸质版|电子版/u.test(owner.object) || routes.some(route => route.stage !== owner.stage)
    || owner.times.length && routes.some(route => route.times.length)) return
  return routes.map(route => {
    const object = owner.object + '（' + route.object + '）'
    return {
      ...route, object, title: route.verb + object, contextQuote: owner.quote,
      times: owner.times.length ? owner.times : route.times,
      materials: [{ ...owner.materials[0], format: [route.object] }],
    }
  })
}

export function bindMediumRoutes(
  source: string, items: ScopedAction[], notes: WithdrawalNote[], requested: (item: ScopedAction) => boolean,
): ScopedAction[] {
  if (!/纸质版|电子版/u.test(source)) return items
  const routes = new Set(items.filter(fragment))
  if (!routes.size) return items
  const sentences = [...source.matchAll(/[^。！!\r\n]+/gu)].filter(match => match[0].trim())
  const lines = sentences.map(match => compact(match[0]))
  const independent = new Set(items.filter(item => !routes.has(item)
    && (item.kind === 'event' && item.times.length > 0 || singleDelivery(item) && requested(item))).map(item => compact(item.quote)))
  const groups = []
  for (let i = 0; i < items.length; i++) {
    if (!routes.has(items[i])) continue
    const prior = items[i - 1]
    const first = items[i]
    const prefix = prior && compact(prior.quote + '，' + first.quote)
    const matching = prefix ? lines.findIndex(line => line.startsWith(prefix)) : -1
    const owner = prior && matching >= 0 ? prior : undefined
    const clauses = [first]
    while (routes.has(items[i + 1])) clauses.push(items[++i])
    const sequence = owner && compact([owner, ...clauses].map(part => part.quote).join('，'))
    const pair = owner && sequence && lines[matching] === sequence && lines.indexOf(sequence) === lines.lastIndexOf(sequence)
      ? separate(owner, clauses, requested) : undefined
    if (pair) independent.add(lines[matching])
    groups.push({ first, owner, pair, matching })
  }

  // A correction outside the triple may affect either route. Only accept
  // separate complete requests with different documents and dated events.
  const replacements = new Map<ScopedAction, ScopedAction[]>()
  const complete = lines.every(line => independent.has(line))
  for (const { first, owner, pair, matching } of groups) {
    if (complete && owner && pair && !lines.some((line, i) => i !== matching && line.includes(owner.object))) {
      replacements.set(owner, pair)
      continue
    }
    const sentence = owner ? sentences[matching] : sentences.find(s => s[0].includes(first.quote))
    const next = owner ? sentences[matching + 1] : undefined
    const restricted = next && /^(?:以上|上述|均由|统一由|无需|不必|取消|暂不|改为|更正)/u.test(next[0].trim())
    const last = restricted ? next : sentence
    const raw = sentence && last && source.slice(sentence.index, last.index + last[0].length).trim()
    const quote = raw && raw.length <= 480 ? raw : first.quote
    if (owner) {
      if (restricted || /无需|不必|取消|暂不|由.{1,14}负责/u.test(quote)) owner.reviewWithdrawal = { deliveryQuote: quote }
      else owner.contextQuote = quote
    }
    const modes = ['纸质版', '电子版'].filter(mode => quote.includes(mode))
    notes.push({ field: '提交要求', quote, message: '请核对' + modes.join('和') + '对应的材料、截止日期和提交去向。'
      + (modes.length === 2 ? '请确认是否两种都要交。' : '') })
  }
  return items.filter(item => !routes.has(item)).flatMap(item => replacements.get(item) ?? [item])
}
