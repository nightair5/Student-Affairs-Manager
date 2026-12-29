import { deliveryRoute } from './deliveryChannel'
import { bindMediumRoutes } from './mediumRoutes'
import { materialName, splitMaterials } from './materialGroups'
import { materialField } from './materialFields'
import { formattedDeadline, formattedFile, materialDeadline } from './materialDeadline'
import type { ScopedAction } from './noticeScope'
import type { WithdrawalNote } from './withdrawn'

interface Field {
  start: number
  end: number
  body: string
  times: ScopedAction['times']
  note: WithdrawalNote
  format?: ReturnType<typeof formattedDeadline>
}

const compact = (value: string) => value.replace(/[ \t\u3000]/gu, '').replace(/,/gu, '，')

function plainDelivery(item: ScopedAction) {
  return item.kind === 'task' && /^(?:提交|上交|递交|报送|交)$/u.test(item.verb)
    && !item.optional && !item.conditional && !item.inferred && !item.roleQuote && !item.after
    && !item.channelReview && !item.reviewWithdrawal && !item.previousDates?.length
}

function namedDestination(item: ScopedAction) {
  if (!item.channel || !plainDelivery(item) || item.times.length || item.materials.length !== 1
    || item.materials[0].name !== item.object || item.channel.quote !== item.quote) return false
  const destination = compact(item.channel.name)
  const text = compact(item.quote)
  return !/[与和及、另再]/u.test(destination) && text.startsWith(item.object) && text.endsWith(destination)
    && /^(?:提|上|递)?交[至到]$/u.test(text.slice(item.object.length, -destination.length))
}

// Match only the files explicitly requested by the original instruction.
// A second attachment might be an extra or a choice (另附 or 二选一).
function requestedFiles(item: ScopedAction) {
  const request = deliveryRoute(item.quote, item.quote.replace(/\s+/gu, '')).text
  const body = request.replace(/^(?:请)?(?:务必|必须|须|需)?/u, '')
  const date = item.times[0]?.rawText
  const abbreviatedForm = item.verb === '填写' && !date && /^(?:填|填好)$/u.test(body.slice(0, -item.object.length))
    && body.endsWith(item.object)
  const requestText = date ? body.replace(/^(?:于|在)/u, '') : body
  const prefix = compact(date ?? '')
  if (!abbreviatedForm && requestText !== prefix + (item.combinedVerb ?? item.verb) + item.object
    && !(item.combinedVerb && requestText === prefix + '填写' + item.object + '并' + item.verb)) return false
  const parts = splitMaterials(item.object).map(materialName)
  return parts.length === item.materials.length
    && (parts.length === 1 || parts.length === 2 && item.materials[0].name !== item.materials[1].name)
    && item.materials.every((m, i) => !m.conditional && !m.choice && m.channel !== null
      && (formattedFile(parts[i])?.name ?? m.format.reduce((part, format) => part.replace(format, ''), parts[i])) === m.name)
}

// Keep the original task and both review notes until all later material and
// channel fields have been bound. One missing or conflicting owner aborts the pair.
export function groupedDeadlines(source: string, documentName: RegExp, notes: WithdrawalNote[]) {
  const groups = new Map<ScopedAction, Field[]>()
  function collect(item: ScopedAction, adjacent: boolean, field: Field) {
    if (item.times.length || field.times.length !== 1) return
    // Resolve the format after standalone fields have been bound, even for one file.
    field.format = formattedDeadline(field.body, field.times[0])
    if (item.materials.length !== 2 && !(item.materials.length === 1 && field.format)) return
    const list = groups.get(item)
    if (list) list.push(field)
    else if (adjacent) groups.set(item, [field])
  }

  // A pair of bare, named destinations can qualify the two files in a
  // single request. Keep independent actions unless the complete pair matches.
  function bindChannels(items: ScopedAction[]) {
    const details = new Set<ScopedAction>()
    for (const [index, owner] of items.entries()) {
      if (owner.materials.length !== 2 || owner.times.length > 1 || owner.channel || !plainDelivery(owner)
        || !requestedFiles(owner) || owner.materials.some(file => file.channel !== undefined)) continue
      const routes = items.slice(index + 1, index + 3)
      if (routes.length !== 2 || !routes.every(namedDestination) || routes[0].object === routes[1].object) continue
      const matched = owner.materials.map(file => routes.find(route => file.name === route.object)?.channel)
      if (!matched[0] || !matched[1]) continue
      const dates = groups.get(owner) ?? []
      if (dates.length && dates.length !== 2) continue
      const sequence = [owner.quote, ...dates.map(field => field.note.quote), ...routes.map(route => route.quote)]
      const rest = compact(source).split(compact(sequence.join('，')))
      if (rest.length !== 2 || /[？?]/u.test(source)) continue
      let outside = rest.join('。')
      const independent = new Set<string>()
      for (const other of items) {
        if (other.after || owner.materials.some(file => other.quote.includes(file.name))) continue
        const quote = compact(other.quote)
        if (other.kind === 'event') outside = outside.replace(quote, '')
        // Only ignore a separate, complete sentence with its own named
        // material and deadline. An unlabeled follow-up can revise this pair.
        else if (other.times.length === 1 && other.times[0].normalizedValue && !other.times[0].needsConfirmation
          && other.materials.length === 1 && other.materials[0].name === other.object
          && !other.conditional && !other.optional && !other.inferred && !other.reviewWithdrawal
          && /^(?:提交|上交|上传|交|递交|报送)$/u.test(other.verb)) {
          independent.add(quote)
        }
      }
      const remainder = outside.split(/[。！!；;\r\n]/u).filter(line => !independent.has(line))
      if (!remainder.flatMap(line => line.split('，')).every(line => {
        if (!line) return true
        const field = materialField(line)
        return field && (field.kind === 'format' || field.kind === 'naming')
          && owner.materials.some(file => file.name === field.subject)
      })) continue
      owner.materials.forEach((file, i) => { file.channel = matched[i] })
      routes.forEach(route => details.add(route))
    }
    return bindMediumRoutes(source, items.filter(item => !details.has(item)), notes,
      item => plainDelivery(item) && requestedFiles(item))
  }

  let expanded = 0
  function expand(item: ScopedAction, _index: number, items: ScopedAction[]): ScopedAction[] {
    const pair = groups.get(item)
    if (!pair || pair.length !== item.materials.length || item.times.length || !requestedFiles(item)
      || (pair.length === 1 && !pair[0].format)
      || (pair.length === 2 && items.length + expanded >= 20)) return [item]
    const [a, b] = pair
    const head = source.slice(0, a.start - 1).trimEnd()
    const tail = source.slice((b ?? a).end)
    if (!head.endsWith(item.quote) || !/^\s*(?:[，,。！!；;]|\r?\n|$)/u.test(tail)) return [item]
    if (b && (!/^[，,]$/u.test(source.slice(a.end, b.start))
      || a.times[0].normalizedValue === b.times[0].normalizedValue)) return [item]
    // An unassigned clause can change the whole group's meaning, even after
    // a full stop. Accept only independent actions and verified file fields.
    let outside = head.slice(0, -item.quote.length) + '。' + tail
    for (const file of item.materials) {
      for (const quote of [...(file.fieldQuotes ?? []), file.channel?.quote]) if (quote) outside = outside.replace(quote, '')
    }
    if (item.materials.some(m => outside.includes(m.name))) return [item]
    for (const other of items) {
      if (other.after?.quote === item.quote) return [item]
      if (other !== item) outside = outside.replace(other.quote, '')
    }
    if (!/^[\s，,。！!；;]*$/u.test(outside)) return [item]
    const split: ScopedAction[] = []
    const used = new Set<Field>()
    for (const file of item.materials) {
      const single = { ...item, object: file.name, title: (item.combinedVerb ?? item.verb) + file.name, materials: [file] }
      const matches = pair.filter(f => (!f.format || f.format.name === file.name)
        && materialDeadline(single, f.body, f.times, true, documentName, !!f.format) === 'same')
      const field = matches[0]
      if (matches.length !== 1 || used.has(field) || field.times[0].calendarEvidence) return [item]
      used.add(field)
      let owned = file
      if (field.format) {
        const { extension } = field.format
        const quotes = file.fieldQuotes ?? []
        if (file.format.some(value => value.toUpperCase() !== extension) || quotes.length >= 18) return [item]
        owned = { ...file, format: file.format.length ? file.format : [extension], fieldQuotes: [...quotes, field.note.quote] }
      }
      split.push({ ...(b ? single : item), materials: [owned], times: [{ ...field.times[0], calendarEvidence: field.note.quote }] })
    }
    for (const field of pair) {
      const index = notes.indexOf(field.note)
      if (index >= 0) notes.splice(index, 1)
    }
    if (b) expanded++
    return split
  }
  return { collect, bindChannels, expand }
}
