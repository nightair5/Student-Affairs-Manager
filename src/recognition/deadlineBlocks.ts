import { deliveryRoute, labeledRoute, type DeliveryChannel } from './deliveryChannel'
import type { LocalTimeMatch } from './localTime'
import type { ScopedAction } from './noticeScope'

interface Row {
  end: number
  field?: LocalTimeMatch
  collective?: { field?: LocalTimeMatch; channel?: DeliveryChannel }
  number?: string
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

const collective = /(?:以上|上述)(?:各项?|全部|所有)?(?:材料|文件|资料|附件|表格)/u
const listNumber = /^(?:[（(]?([一二三四五六七八九十\d]+)[、.．）)]|[-*•])/u
const handIn = /^(?:提交|上交|交付|递交|报送|上传|交)$/u

// Both "上述材料须在...前提交" and "请于...前提交上述材料" refer
// back to the list. Only strip destinations accepted by the channel reader.
function collectiveRow(quote: string, readTimes: (s: string) => LocalTimeMatch[]) {
  const marker = collective.exec(quote)?.[0]
  if (!marker) return
  const labelAt = quote.search(/[，,]/u)
  const name = labelAt >= 0 ? labeledRoute(quote.slice(labelAt + 1))?.name : deliveryRoute(quote, quote).name
  const channel = name ? { name, quote } : undefined
  const text = !name ? quote : labelAt >= 0 ? quote.slice(0, labelAt).trimEnd()
    : quote.slice(0, quote.lastIndexOf(name)).trimEnd().replace(/[到至]$/u, '').trimEnd()
  if (!text.startsWith(marker) && !text.endsWith(marker)) return
  const times = readTimes(text)
  if (times.length > 1 || /暂定|拟定|[?？]$/u.test(text)) return {}
  if (!times.length) return
  const [time] = times
  const prefix = text.slice(0, time.start).replace(marker, '').replace(/\s+/gu, '')
  const tail = text.slice(time.end).replace(marker, '').replace(/\s+/gu, '')
  const suffix = text.slice(time.end).match(/^\s*(?:之前|前)/u)?.[0] ?? ''
  const delivery = /^(?:均|都|一并|统一)?(?:请|须|需|应|必须|务必)?(?:在|于)?$/u.test(prefix)
    && /^(?:之前|前)(?:一并|统一|完成)?(?:提交|上交|交付|递交|报送|上传|交)$/u.test(tail)
  if (!delivery && !(label.test(prefix) && /^(?:之前|前)?$/u.test(tail))) return
  return { field: { ...time, rawText: time.rawText + suffix, calendarEvidence: quote }, channel }
}

function bindCollective(rows: Row[], i: number, field: LocalTimeMatch | undefined, actions: ScopedAction[], kept: Set<ScopedAction>) {
  const row = rows[i]
  const [summary] = row.actions
  if (row.actions.length > 1 || summary && (!kept.has(summary) || summary.kind !== 'task'
    || summary.after || summary.previousDates?.length || summary.reviewWithdrawal)) return
  const owners: Row[] = []
  const stage = rows[i - 1]?.actions[0]?.stage
  for (let j = i - 1; rows[j]?.number !== undefined; j--) {
    const candidate = rows[j]
    const [item] = candidate.actions
    if (candidate.actions.length !== 1 || !kept.has(item) || item.stage !== stage
      || item.kind !== 'task' || !handIn.test(item.verb)) break
    owners.push(candidate)
    if (candidate.number === '1' || candidate.number === '一') break
  }
  if (!owners.length && (rows[i - 1]?.number || !rows.some((entry, pos) =>
    pos < i && entry.number && entry.actions.some(item => handIn.test(item.verb))))) return
  const next = rows[i + 1]
  if (!field || next?.changesDeadline || next?.collective || next?.field || rows[i - 1]?.collective) {
    if (summary) {
      summary.inferred = true
      summary.times = summary.times.map(time => ({ ...time, precision: 'vague', normalizedValue: null, needsConfirmation: true }))
    }
    return
  }
  if (owners.length < 2) {
    // Preserve a separate submission after preparation steps. A dangling
    // reference to earlier deliveries stays available for manual review.
    if (summary) summary.inferred = true
    return
  }
  if (summary?.conditional && !owners.every(owner => owner.actions[0].conditional)
    || summary?.optional && !owners.every(owner => owner.actions[0].optional)) return
  const channel = row.collective?.channel
  for (const owner of owners) {
    assign(owner, field, kept)
    if (!channel) continue
    const item = owner.actions[0]
    if (item.channelReview || item.channel && item.channel.name !== channel.name) {
      item.channel = undefined
      item.channelReview = channel.quote
    } else item.channel ??= channel
  }
  // Remove just the redundant reference. Preparations, meetings and distinct
  // delivery instructions were excluded before we reached this point.
  if (summary) {
    const represented = owners.some(owner => owner.actions[0].times.some(time =>
      time.calendarEvidence === field.calendarEvidence || field.normalizedValue && time.normalizedValue === field.normalizedValue))
    if (represented) actions.splice(actions.indexOf(summary), 1)
    else summary.inferred = true
  }
}

/** Locate original line breaks before parsing. Resolve after action
 * extraction, when multiple owners, withdrawals and local overrides are known. */
export function deadlineBlocks(source: string, readTimes: (s: string) => LocalTimeMatch[]) {
  if (!/[\r\n]/u.test(source) || !/截止|前[：:]/u.test(source) && !collective.test(source)) return
  const rows: Row[] = []
  for (const match of source.matchAll(/[^\r\n]*(?:\r\n|[\r\n]|$)/gu)) {
    const text = match[0].trim().replace(/[。；;]$/u, '').trimEnd()
    const marker = listNumber.exec(text)
    rows.push({ end: match.index + match[0].length, field: deadlineRow(text, readTimes),
      collective: collectiveRow(text, readTimes), number: marker?.[1] ?? marker?.[0],
      changesDeadline: /截止|期限/u.test(text) && /另行|取消|作废|变更|更正|待定|延期|延长|推迟|改至|改为/u.test(text),
      list: bullet.test(text), introduction: /[：:]$/u.test(text), actions: [] })
  }
  if (!rows.some(row => row.field || row.collective)) return
  let cursor = 0
  return {
    add(start: number, item: ScopedAction) {
      while (cursor < rows.length && rows[cursor].end <= start) cursor++
      rows[cursor]?.actions.push(item)
    },
    bind(actions: ScopedAction[]) {
      const kept = new Set(actions)
      rows.forEach((row, i) => {
        if (row.collective) return bindCollective(rows, i, row.collective.field, actions, kept)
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
