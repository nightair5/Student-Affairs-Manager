import type { LocalTimeMatch } from './localTime'
import type { ScopedAction } from './noticeScope'

interface Row {
  end: number
  field?: LocalTimeMatch
  list: boolean
  introduction: boolean
  changesDeadline: boolean
  actions: ScopedAction[]
}

const bullet = /^\s*(?:[-*•]|\d+[、.．]|[（(][一二三四五六七八九十\d]+[）)])/u
const label = /^(?:提交|交付)?截止(?:时间|日期)?(?:为|至)?[：:]?$/u

/** The entire row must be a field. In particular, "报名截止" and a
 * sentence with its own subject must still go through action parsing. */
function deadlineRow(text: string, readTimes: (s: string) => LocalTimeMatch[]) {
  if (!/截止|前[：:]/u.test(text)) return
  const times = readTimes(text)
  if (times.length !== 1) return
  const [time] = times
  const prefix = text.slice(0, time.start).replace(/\s+/gu, '')
  const tail = text.slice(time.end).replace(/\s+/gu, '')
  if (!(label.test(prefix) && /^(?:之前|前)?$/u.test(tail))
    && !(!prefix && /^(?:截止|之前|前)[：:]$/u.test(tail))) return
  const suffix = text.slice(time.end).match(/^\s*(?:之前|前)/u)?.[0] ?? ''
  return { ...time, rawText: time.rawText + suffix, calendarEvidence: text }
}

function assign(row: Row, field: LocalTimeMatch, kept: Set<ScopedAction>) {
  if (row.actions.length !== 1) return
  const [action] = row.actions
  if (!kept.has(action) || action.kind !== 'task' || action.times.length || action.previousDates?.length) return
  // Each task owns its time independently. Only the citation is shared.
  action.times = [{ ...field }]
}

/** Locate original line breaks before parsing. Resolve after action
 * extraction, when multiple owners, withdrawals and local overrides are known. */
export function deadlineBlocks(source: string, readTimes: (s: string) => LocalTimeMatch[]) {
  if (!/[\r\n]/u.test(source) || !/截止|前[：:]/u.test(source)) return
  const rows: Row[] = []
  for (const match of source.matchAll(/[^\r\n]*(?:\r\n|[\r\n]|$)/gu)) {
    const text = match[0].trim().replace(/[。；;]$/u, '').trimEnd()
    rows.push({ end: match.index + match[0].length, field: deadlineRow(text, readTimes),
      changesDeadline: /截止|期限/u.test(text) && /另行|取消|作废|变更|更正|待定|延期|推迟|改至|改为/u.test(text),
      list: bullet.test(text), introduction: /[：:]$/u.test(text), actions: [] })
  }
  if (!rows.some(row => row.field)) return
  let cursor = 0
  return {
    add(start: number, item: ScopedAction) {
      while (cursor < rows.length && rows[cursor].end <= start) cursor++
      rows[cursor]?.actions.push(item)
    },
    bind(actions: ScopedAction[]) {
      const kept = new Set(actions)
      rows.forEach((row, i) => {
        if (!row.field || row.actions.length || rows[i - 1]?.field || rows[i + 1]?.field) return
        const prior = rows[i - 1]
        const next = rows[i + 1]
        if (next?.changesDeadline) return
        const hasCandidate = prior?.actions.some(action => action.kind === 'task' && !action.times.length)
        if (!row.introduction && hasCandidate) {
          // A single unqualified field after several list entries is ambiguous.
          if (!prior.list || !rows[i - 2]?.list) assign(prior, row.field, kept)
          return
        }
        // A leading field governs a contiguous numbered list, never the
        // next arbitrary paragraph, stage heading or unnumbered statement.
        const stage = next?.actions[0]?.stage
        for (let j = i + 1; rows[j]?.list && !rows[j].field; j++) {
          if (!rows[j].actions.length || rows[j].actions.some(action => action.stage !== stage)) break
          assign(rows[j], row.field, kept)
        }
      })
    },
  }
}
