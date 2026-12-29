import type { LocalTimeMatch } from './localTime'
import type { ScopedAction } from './noticeScope'
import { holdForReview } from './timingNotes'
import { materialField } from './materialFields'
import { roleHeading } from './noticeActor'

interface Piece {
  start: number
  end: number
  text: string
  breakBefore: string
}

export type NoticeStage = { title: string; audience?: string }
const heading = /^\s*(?:[^：:]{1,28}(?:安排|流程|通知)[：:]\s*)?((?:[一二三四五六七八九十\d]+[、.．]|[（(][一二三四五六七八九十\d]+[）)])\s*)?(【)?(第[一二三四五六七八九十\d]{1,3}阶段|(?:作品提交|材料提交|面试|培训|讲座)(?:阶段|环节)|(?:初赛|复赛|预赛|决赛|半决赛|初审|复审|终审|报名|选题|开题|中期检查|答辩|结题|结项|验收)(?:阶段|环节)?)([（(]([^（）()]{1,20})[）)])?(】)?\s*([：:]?)\s*/u
const directive = /答辩|面试|陈述|提交|递交|报送|上传|填写|打印|下载|核对|确认|申请|参加|出席|完成|拍摄|撰写|制作|领取|发送|交付|准备|回复|签到|携带|上交|报名表/u
const listItem = /^\s*(?:[-*•]|\d+[、.．]|[（(][一二三四五六七八九十\d]+[）)])/u
function readStage(text: string, hasDeadline = false) {
  const match = heading.exec(text)
  if (!match || !!match[2] !== !!match[6]) return
  const [, ordinal, bracket, name, suffix, detail, , colon] = match
  const audience = detail && roleHeading(detail) === 'restricted' ? detail : undefined
  if (suffix && !audience && (!name.startsWith('第') || /[年月日点\d]|时间|待定/u.test(detail))) return
  const title = suffix && !audience ? name + suffix : name
  const body = text.slice(match[0].length)
  // A list number alone must not turn a registrant or prerequisite into a heading.
  if (ordinal && !bracket && !suffix && !colon && name === '报名' && /^(?:者|(?:成功)?(?:之)?后)/u.test(body)) return
  const marked = ordinal || bracket || colon || /阶段|环节/u.test(name)
  if (!body && !marked && !(hasDeadline && /赛$/u.test(name))) return
  // A date-only “报名：4月5日截止” is a real registration deadline.
  if (body && (!directive.test(body) || !marked && (!/赛$/u.test(name)
    || !/^(?:\d|请|于|入围|晋级|全体|须)/u.test(body)))) return
  return { stage: { title, audience }, offset: match[0].length, body }
}

type ReadTimes = (text: string) => LocalTimeMatch[]

interface StageTime {
  field: LocalTimeMatch
  event?: string
}

function revision(quote: string, previous: StageTime, readTimes: ReadTimes): StageTime | undefined {
  if (previous.event) return
  const label = /^(?:本阶段)?(?:提交|交付)?截止(?:日期|时间)?[：:]?\s*/u.exec(quote)
  if (!label) return
  const value = quote.slice(label[0].length)
  if (/^(?:另行通知|待定|尚未确定|待通知)$/u.test(value)) {
    return { field: { ...previous.field, rawText: value, normalizedValue: null, isAllDay: false,
      needsConfirmation: true, precision: 'vague', calendarEvidence: quote } }
  }
  const times = readTimes(value)
  if (times.length !== 1) return
  const [stamp] = times
  if (!/^(?:现已|现|已)?(?:延长至|推迟至|调整至|改至|改为|更正为)\s*$/u.test(value.slice(0, stamp.start))
    || !/^(?:之前|前)?$/u.test(value.slice(stamp.end).trim())) return
  return { field: { ...stamp, calendarEvidence: quote } }
}

// Read only a complete parenthesized time on a standalone heading.
// Keep the original line for the time citation, separate from the stage name.
function datedHeading(quote: string, next: Piece | undefined, readTimes: ReadTimes) {
  if (!next || !/[（(]/u.test(quote) || !/[\n\r]/u.test(next.breakBefore)
    || /\n\s*\n/u.test(next.breakBefore) || !(directive.test(next.text) || listItem.test(next.text))) return
  const suffix = /[（(]([^（）()]{1,60})[）)](】?)\s*([：:]?)$/u.exec(quote)
  if (!suffix) return
  const header = quote.slice(0, suffix.index).trimEnd() + suffix[2] + suffix[3]
  const found = readStage(header, true)
  if (!found || found.body || found.stage.title === '报名') return
  const detail = suffix[1]
  const times = readTimes(detail)
  if (times.length !== 1) return
  const [stamp] = times
  const before = detail.slice(0, stamp.start).replace(/\s+/gu, '')
  const after = detail.slice(stamp.end).replace(/\s+/gu, '')
  const attendance = /^(?:请)?((?:参加|出席)(.+))$/u.exec(next.text.trim())
  if (!before && !after && attendance && attendance[2] === found.stage.title.replace(/阶段$|环节$/u, '')) {
    return { found, timing: { event: attendance[1], field: { ...stamp, calendarEvidence: quote } } }
  }
  const label = /^(?:提交|交付)?截止(?:日期|时间)?(?:暂定|拟定)?(?:为|至)?[：:]?$/u
  if (!(label.test(before) && /^(?:前|之前)?$/u.test(after))
    && !(/^(?:暂定|拟定)?(?:于|在)?$/u.test(before) && /^(?:前|之前)?截止$/u.test(after))) return
  const time = /暂定|拟定/u.test(detail) ? holdForReview(stamp) : stamp
  return { found, timing: { field: { ...time, calendarEvidence: quote } } }
}

/** Trim heading syntax for action parsing while preserving original offsets.
 * Standalone headings govern the next paragraph/list. Inline labels end with
 * their sentence, so they cannot reclassify the next independent notice. */
export function stageClauses(source: Piece[], readTimes: ReadTimes) {
  const timings = new Map<NoticeStage, StageTime>()
  const pieces: Piece[] = []
  const spans: Array<{ start: number; end: number; stage: NoticeStage }> = []
  let current: NoticeStage | undefined
  let separate = false
  let first = false
  for (const [i, piece] of source.entries()) {
    if (current && !/\n\s*\n/u.test(piece.breakBefore)) {
      const timing = timings.get(current)
      const change = timing && revision(piece.text.trim(), timing, readTimes)
      if (change) {
        timings.set(current, change)
        continue
      }
    }
    const dated = datedHeading(piece.text.trim(), source[i + 1], readTimes)
    const found = dated?.found ?? readStage(piece.text)
    if (found) {
      current = found.stage
      if (dated) timings.set(current, dated.timing)
      separate = !found.body
      first = separate
      if (separate) continue
    } else if (current) {
      const blank = /\n\s*\n/u.test(piece.breakBefore)
      const boundary = /[。！？!?\r\n；;]/u.test(piece.breakBefore)
      const continued = separate && (listItem.test(piece.text) || materialField(piece.text.trim())
        || /[\r\n]/u.test(piece.breakBefore) && directive.test(piece.text) && !/[：:](?!\d)/u.test(piece.text))
      if (blank || boundary && !first && !continued
        || /^\s*(?:另行通知|其他事项|另一(?:条|个)通知|注意事项|补充说明)[：:]/u.test(piece.text)) current = undefined
      first = false
    }
    const start = piece.start + (found?.offset ?? 0)
    if (current) spans.push({ start, end: piece.end, stage: current })
    pieces.push(found ? { ...piece, start, text: found.body } : piece)
  }
  let cursor = 0
  function at(start: number) {
    while (cursor < spans.length && spans[cursor].end <= start) cursor++
    const span = spans[cursor]
    return span && span.start <= start ? span.stage : undefined
  }
  function bind(items: ScopedAction[]) {
    for (const item of items) {
      if (!item.stage || item.times.length || item.previousDates?.length || item.reviewWithdrawal) continue
      const timing = timings.get(item.stage)
      if (!timing || (timing.event ? item.kind !== 'event' || item.title !== timing.event : item.kind !== 'task')) continue
      item.times = [{ ...timing.field }]
    }
  }
  return { pieces, at, bind }
}
