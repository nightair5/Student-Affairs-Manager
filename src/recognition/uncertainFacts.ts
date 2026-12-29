import type { LocalTimeMatch } from './localTime'
import type { RecognitionAmbiguity } from './types'

const dayLabel = /^(?:一天|当天|当日|全天)?(?:共?[一二三四五六七八九十\d]+(?:步|项|场))?(?:流程|日程|安排|时间表)?[：:]$/u
export const pendingVenue = /^(?:具体)?(?:地点|教室|会场|场地|会议室|地址)[：:]?(?:未定|待定|待通知|另行通知|稍后通知|后续通知|后面说|稍后公布)$/u

/** A date introducing a list of clocks is their context, not another deadline.
 * The clock parser alone supplies exact dates. An omitted month stays unknown. */
export function dailyHeadingScope() {
  let heading: string | undefined
  return (text: string, times: LocalTimeMatch[], separator: string) => {
    const [day, first] = times
    const headingHere = day?.hasDate && !day.hasClock && !text.slice(0, day.start).trim()
      && (day.precision === 'date_only' || /^(?:0?[1-9]|[12]\d|3[01])\s*[日号]$/u.test(day.rawText))
      && first?.hasClock && !first.hasDate && !first.isRangeEnd
      && dayLabel.test(text.slice(day.end, first.start).replace(/\s+/gu, ''))
    if (headingHere) {
      heading = text.slice(day.start, first.start).trim()
      times = times.slice(1)
    } else if (!/^[，,；;]$/u.test(separator) || !times.length || times.some(t => t.hasDate || !t.hasClock)) {
      heading = undefined
    }
    if (!heading) return times
    return times.map(time => ({ ...time, calendarEvidence: heading }))
  }
}

export function timeQuestion(
  time: LocalTimeMatch, title: string, isEvent: boolean, evidenceIds: string[], ambiguities: RecognitionAmbiguity[],
) {
  const month = time.calendarEvidence?.match(/^(\d{1,2}\s*[日号]).*[：:]$/u)
  if (month && time.hasClock && !time.normalizedValue) {
    const id = evidenceIds[evidenceIds.length - 1]
    if (ambiguities.some(a => a.field === '日程月份' && a.evidenceIds.includes(id))) return
    ambiguities.push({
      id: 'ambiguity-' + (ambiguities.length + 1), field: '日程月份', evidenceIds: [id], options: [],
      message: '通知只写了“' + month[1] + '”，请核对这组日程的月份。',
    })
    return
  }
  const period = time.hasDate && !time.hasClock && /清晨|早晨|早上|上午|下午|傍晚|晚上|夜间|夜里|凌晨/u.test(time.rawText)
  ambiguities.push({
    id: 'ambiguity-' + (ambiguities.length + 1), field: title + (isEvent ? '时间' : '截止时间'), options: [], evidenceIds,
    message: '请核对“' + time.rawText + '”的' + (period ? '日期和具体时刻' : '具体日期和时间'),
  })
}
