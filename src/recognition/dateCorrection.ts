import { revisedDelivery, type DeliveryChannel } from './deliveryChannel'
import { isBackground, readAction, revisionPattern, type LocalAction } from './localActions'
import type { LocalTimeMatch } from './localTime'

interface Clause {
  start: number
  end: number
  text: string
  breakBefore: string
}

type ReadTimes = (value: string) => LocalTimeMatch[]
const delayed = /(?:延期|推迟|延后|延迟|提前)(?:了|啦)?$/u
const withdrawn = /^(?:目前|现已|现|现在|已经)?(?:延期|推迟|延后|延迟)(?:了|啦)?$/u
const oldLead = /^(?:原定|原来|之前|此前|原截止时间|原收件日)(?:于|为|是)?[：:]?(?:前)?$/u
const confirmed = /(?:最终|现已|现)(?:确)?定(?:为|于|在)/u
const replacement = revisionPattern.source + '|延(?:后|迟)(?:至|到)|' + confirmed.source
const markerPattern = new RegExp(replacement, 'gu')
const continuation = new RegExp('^(?:目前|现已|现|现在|再次|又|再|后|最终|截止时间|日期|时间)?(?:' + replacement + ')[：:]?(?:之前|前|了)?$', 'u')
const adjacent = (piece?: Clause) => piece && /^[，,][ \t]*$/u.test(piece.breakBefore)

/** Only a subjectless confirmation can complete an adjacent tentative date
 * across a full stop. Never search backwards across unrelated statements. */
export function correctionClauses<T extends Clause>(source: string, pieces: T[], readTimes: ReadTimes,
  withoutTimes: (text: string, times: LocalTimeMatch[]) => string) {
  const result: Array<T & { subjectText?: string; revisedChannel?: DeliveryChannel; withdrawn?: boolean; oldNote?: string }> = []
  for (let i = 0; i < pieces.length; i++) {
    const first = pieces[i]
    const next = pieces[i + 1]
    const postponed = delayed.test(first.text.trim())
    if (next && /^[，,。][ \t]*$/u.test(next.breakBefore) && next.end - first.start <= 450
      && /暂定|拟于|原定/u.test(first.text) && !isBackground(first.text) && confirmed.test(next.text)) {
      const current = readTimes(next.text)
      const label = withoutTimes(next.text, current)
      if (current.length === 1 && readTimes(first.text).length === 1 && label.match(confirmed)?.[0] === label) {
        result.push({ ...first, text: source.slice(first.start, next.end), end: next.end, subjectText: first.text })
        i++
        continue
      }
    }
    if (!adjacent(next) || isBackground(first.text)) { result.push(first); continue }
    const retiredTime = /^(?:原定时间|原截止时间|原时间)(?:已经|已)?作废$/u.test(next.text.trim())
    const change = retiredTime || postponed || revisionPattern.test(first.text) || revisionPattern.test(next.text)
      || /延(?:后|迟)/u.test(next.text) || withdrawn.test(next.text.trim())
    if (!change) { result.push(first); continue }
    const firstTimes = readTimes(first.text)
    const nextTimes = readTimes(next.text)
    const isOldNote = nextTimes.length === 1 && oldLead.test(withoutTimes(next.text, nextTimes))
    if (isOldNote && firstTimes.length && revisionPattern.test(first.text)) {
      result.push({ ...first, end: next.end, oldNote: nextTimes[0].rawText })
      i++
      continue
    }
    const hasOldClause = (postponed && isOldNote || retiredTime && firstTimes.length) && adjacent(pieces[i + 2])
    let end = hasOldClause ? i + 1 : i
    let cancelled = false
    let revisedChannel: DeliveryChannel | undefined
    if (postponed || firstTimes.length) {
      const firstText = withoutTimes(first.text, firstTimes)
      const subject = (implicitDeadline(firstText, true) ?? readAction(firstText, true))?.object.replace(/^参加/u, '')
      while (adjacent(pieces[end + 1]) && pieces[end + 1].end - first.start <= 450) {
        const part = pieces[end + 1].text
        const times = end === i ? nextTimes : readTimes(part)
        const label = withoutTimes(part, times)
        const rest = subject && label.startsWith(subject) ? label.slice(subject.length) : label
        if (!times.length && withdrawn.test(rest)) { cancelled = true; end++; break }
        if (!times.length) break
        if (!continuation.test(rest)) {
          const channel = times.length === 1 && revisedDelivery(first.text, firstText, part, rest)
          if (!channel) break
          revisedChannel = channel
        }
        end++
      }
    }
    if (end === i || hasOldClause && end === i + 1) {
      result.push(first)
      continue
    }
    const last = pieces[end]
    result.push({ ...first, text: source.slice(first.start, last.end), end: last.end, subjectText: first.text, revisedChannel, withdrawn: cancelled })
    i = end
  }
  return result
}

/** Use the last explicit replacement in source order. The new deadline may
 * have moved earlier. An old date survives only as text for the review note. */
export function effectiveDates(text: string, times: LocalTimeMatch[], cancelled?: boolean) {
  let index = 0
  // A dated event can itself end in a withdrawal, without a second clause.
  const retired = times.length && delayed.test(text.trim()) && !/(?:不|未|无须|无需|不再|不会|没有|是否|可能|或将|申请|如|若)[^，,。；;]{0,16}(?:延期|延后|延迟|推迟|提前)/u.test(text)
  if (cancelled || retired) index = times.length
  else for (const marker of text.matchAll(markerPattern)) {
    const end = marker.index + marker[0].length
    let next = index
    while (next < times.length && times[next].start < end) next++
    if (next > 0 && next < times.length && /^[\s：:]*$/u.test(text.slice(end, times[next].start))
      && !/(?:未|没有|不|并未|不再|格式|名称|题目|标题|命名|文件名)$/u.test(text.slice(0, marker.index))) index = next
  }
  return { current: times.slice(index), previousDates: times.slice(0, index).map(t => t.rawText) }
}

export function implicitDeadline(text: string, corrected: boolean): LocalAction | null {
  const label = text.match(/^([^：:，、]{0,28}(?:报告|材料|摘要|论文|作业|方案|稿|作品|表|文档|海报))(.+)$/u)
  if (!label || !/^(?:还是|仍然是|仍是|仍为)(?:前)?$/u.test(label[2])
    && !(corrected && /^(?:原定于?|原来|原收件日为?|截止(?:时间)?[由从]?|延期|推迟|延后|延迟|提前)(?:了|啦)?$/u.test(label[2]))) return null
  const subject = label[1]
  if (!subject || /^(?:提交|请|需|要|上传|由|学校|学院|老师|办理|参加)/u.test(subject)) return null
  return { kind: 'task', verb: '提交', object: subject, title: '提交' + subject, inferred: true }
}
