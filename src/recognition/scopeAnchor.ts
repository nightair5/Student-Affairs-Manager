import { isBackground, revisionPattern } from './localActions'
import { extractLocalTimes, type LocalTimeMatch } from './localTime'

const sameDay = /^(?:同日|当日)/u
const monthAndDay = /月|\/|\d{4}\s*-/u
type ResolvedClock = Pick<LocalTimeMatch, 'normalizedValue' | 'precision' | 'needsConfirmation' | 'calendarEvidence'>

/** Resolve only clocks explicitly tagged as the same day. Keys are original source
 * offsets, so resolving one clause never supplies a date to a bare clock elsewhere. */
export function laterSameDayClocks(source: string, referenceTime: Date, zone: string) {
  const resolved = new Map<number, ResolvedClock>()
  if (!/同日|当日/u.test(source)) return resolved
  for (const sentence of source.matchAll(/[^。！？!?\r\n]+/gu)) {
    const text = sentence[0]
    if (!/同日|当日/u.test(text) || !monthAndDay.test(text)) continue
    if (revisionPattern.test(text) || /原定|原来|改期|延期|推迟|更正|延后/u.test(text)) continue
    if (text.split(/[，,；;]/u).some(clause => isBackground(clause.trim()))) continue
    const times = extractLocalTimes(text, referenceTime, zone)
    const dates = times.filter(t => t.hasDate && !sameDay.test(t.rawText))
    if (dates.length !== 1 || times.some(t => !t.hasDate && !t.hasClock)) continue
    const anchor = dates[0]
    if (!anchor.normalizedValue || !monthAndDay.test(anchor.rawText)) continue
    // A midnight rollover or an explicit offset can move the anchor to another civil day.
    if (anchor.rawText.includes('T') || (anchor.normalizedValue.includes('T00:') && /晚|夜|24|二十四/u.test(anchor.rawText))) continue
    const date = anchor.normalizedValue.slice(0, 10)
    for (const [index, time] of times.entries()) {
      if (time.start >= anchor.start) break
      if (!sameDay.test(time.rawText) || !time.hasClock || time.isRangeEnd || times[index + 1]?.isRangeEnd) continue
      // “结果公布当日” refers to that event, whereas “请在当日” can refer to this date.
      if (time.rawText.startsWith('当日') && !/(?:^|[，,；;、：:于在请须需应]|最晚|务必)$/u.test(text.slice(0, time.start).trimEnd())) continue
      const [clock] = extractLocalTimes(time.rawText, referenceTime, zone, date)
      if (clock?.precision !== 'exact' || !clock.normalizedValue) continue
      resolved.set(sentence.index + time.start, {
        normalizedValue: clock.normalizedValue, precision: 'exact', needsConfirmation: false, calendarEvidence: anchor.rawText,
      })
    }
  }
  return resolved
}
