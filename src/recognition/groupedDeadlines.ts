import { deliveryRoute } from './deliveryChannel'
import { materialDeadline } from './materialDeadline'
import type { ScopedAction } from './noticeScope'
import type { WithdrawalNote } from './withdrawn'

interface Field {
  start: number
  end: number
  body: string
  times: ScopedAction['times']
  note: WithdrawalNote
}

// Splitting is safe only when the original instruction itself requests both
// files. Having two attachments does not establish that (e.g. 另附 or 二选一).
function requestedBoth(item: ScopedAction) {
  const request = deliveryRoute(item.quote, item.quote.replace(/\s+/gu, '')).text
  if (request.replace(/^(?:请)?(?:务必|必须|须|需)?/u, '') !== item.verb + item.object) return false
  const parts = item.object.split(/[和与及、]/u)
  return parts.length === 2 && item.materials.length === 2 && item.materials[0].name !== item.materials[1].name
    && item.materials.every((m, i) => !m.conditional && !m.choice && m.channel !== null
      && m.format.reduce((part, format) => part.replace(format, ''), parts[i]) === m.name)
}

// Keep the original task and both review notes until all later material and
// channel fields have been bound. One missing or conflicting owner aborts the pair.
export function groupedDeadlines(source: string, documentName: RegExp, notes: WithdrawalNote[]) {
  const groups = new Map<ScopedAction, Field[]>()
  function collect(item: ScopedAction, adjacent: boolean, field: Field) {
    if (item.materials.length !== 2 || item.times.length || field.times.length !== 1) return
    const list = groups.get(item)
    if (list) list.push(field)
    else if (adjacent) groups.set(item, [field])
  }

  let expanded = 0
  function expand(item: ScopedAction, _index: number, items: ScopedAction[]): ScopedAction[] {
    const pair = groups.get(item)
    if (pair?.length !== 2 || items.length + expanded >= 20 || item.times.length || !requestedBoth(item)) return [item]
    const [a, b] = pair
    const head = source.slice(0, a.start - 1).trimEnd()
    const tail = source.slice(b.end)
    if (!head.endsWith(item.quote) || !/^[，,]$/u.test(source.slice(a.end, b.start))
      || !/^\s*(?:[，,。！!；;]|\r?\n|$)/u.test(tail)
      || a.times[0].normalizedValue === b.times[0].normalizedValue) return [item]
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
      const single = { ...item, object: file.name, title: item.verb + file.name, materials: [file] }
      const matches = pair.filter(f => materialDeadline(single, f.body, f.times, true, documentName) === 'same')
      const field = matches[0]
      if (matches.length !== 1 || used.has(field) || field.times[0].calendarEvidence) return [item]
      used.add(field)
      split.push({ ...single, times: [{ ...field.times[0], calendarEvidence: field.note.quote }] })
    }
    for (const field of pair) {
      const index = notes.indexOf(field.note)
      if (index >= 0) notes.splice(index, 1)
    }
    expanded++
    return split
  }
  return { collect, expand }
}
