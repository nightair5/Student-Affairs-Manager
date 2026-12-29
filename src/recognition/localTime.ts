import { addDateOnlyDays, instantToWallClock, isDateOnly, zonedLocalDateTimeToInstant } from '../lib/timeSemantics'
import { courseDocumentSuffix, eventNoun, revisionPattern } from './localActions'
import type { CalendarMonth } from './monthHeading'
import type { TimePointSuggestionV2 } from './types'

export interface LocalTimeMatch extends Pick<TimePointSuggestionV2,
  'rawText' | 'normalizedValue' | 'precision' | 'isAllDay' | 'needsConfirmation'> {
  start: number
  end: number
  hasDate: boolean
  hasClock: boolean
  isRangeEnd: boolean
  calendarEvidence?: string
  monthEvidence?: string
  yearMissing?: boolean
  calendarIssue?: string
  calendarShift?: boolean
}

// Keep OCR-confusable digits within the original span but never silently guess their value.
const numeral = /(?:[\dIOl]{1,2}|[零〇一二两三四五六七八九十]{1,3})/
const yearLabel = /(?:(?:\d{4}|[〇零一二三四五六七八九]{4})\s*年|[今本明去前后]年)\s*/u
const namedYears = new Map([['前年', -2], ['去年', -1], ['本年', 0], ['今年', 0], ['明年', 1], ['后年', 2]])
const calendarDate = new RegExp(
  '(?:' + yearLabel.source + ')?' + numeral.source + '\\s*月\\s*' + numeral.source + '(?:\\s*[日号])?'
  + '|' + yearLabel.source + '(?:' + numeral.source + '\\s*月|\\d{1,2}/\\d{1,2})'
  + '|\\d{4}\\s*[-/]\\s*\\d{1,2}\\s*[-/]\\s*\\d{1,2}|\\d{1,2}/\\d{1,2}'
  + '|\\d{1,2}\\s*[日号](?!楼|馆|教室|宿舍|线|车|窗口)', 'u',
)
const weekdayLabel = /[ \t]*[（(]\s*(?:星期|周)([一二三四五六日天])\s*[)）]/
// Consume the whole relative expression. An unsupported longer form must not
// fall back to a valid suffix (e.g. the last 下周一 in 下下下周一).
const weekPhrase = /(?:本|这|(?<![上下])[上下]+)[ \t]*(?:个[ \t]*)?(?:周(?:[ \t]*星期)?|星期)/u
const relativeDate = new RegExp(
  '今天|今日|明天|明日|(?<!大)大*后天|后日|[今明][早晚]|同日|当日|次日|第二天'
  + '|(?:' + weekPhrase.source + '|周|星期)[ \\t]*[一二三四五六日天]', 'u',
)
const elapsed = /(?:(?:今天起|今日起|未来|今后)[ \t]*)?(?:\d{1,4}|[一二两三四五六七八九十百几]{1,6})[ \t]*(?:天|日|周|个?(?:小时|星期|工作日|自然日))(?:之|以)?(?:后|内)/u
const openWeek = new RegExp('(?:' + weekPhrase.source + '末?|周末)', 'u')
const period = /清晨|早晨|早上|上午|中午|下午|傍晚|晚上|夜间|夜里|凌晨/
const clock = new RegExp(
  '(?:(' + period.source + '|晚)\\s*)?(' + numeral.source + ')\\s*'
  + '(?:[:：]\\s*([\\dIOl]{2})(?!\\d)|[点时](?:\\s*(' + numeral.source + ')(?:\\s*分)?|\\s*(半))?)'
  + '(?!要求|意见|建议|说明(?!会)|事项|以内|长|间|限|段|小时|钟头)', 'u',
)
// An offset from another event cannot be anchored to the date of the notice itself.
const eventRelative = /下次[\p{Script=Han}]{0,8}?(?:开始|结束|上课|课|课上)前|(?:(?:讲座|活动|课程|答辩|会议|比赛|面试|考试|培训)?结束|听完|(?:自结果)?发布|公布|收到)(?:后(?:的)?|之时起)(?:(?:次日|第二天)(?:中午|上午|下午|晚上)?前?|\d+\s*(?:小时|天|日)内)/u
const unspecified = new RegExp('近期|近日|月底|月末|另行通知|(?:时间|日期)(?:待定|尚未确定|目前未知|未定|未知)'
  + '|(?<=(?:' + revisionPattern.source + ')[ \\t]*)(?:待定|未定)', 'u')
const time = new RegExp(clock.source + '|' + period.source, 'u')
// Consume a whole month expression before the bare-day branch can use the
// preceding clause's month. Keep document names such as 本月计划 intact.
const monthName = /(?:本|这|每|(?<![上下])[上下]+(?:[ \t]+[上下]+){0,2})[ \t]*(?:个[ \t]*)?月/u
const monthPart = /(?:[上中下]旬|[初中底末]|(?:最后一|第[一二三四五1-5])个?(?:工作日|(?:周|星期)[一二三四五六日天]))/u
const monthAction = /(?:请|须|应|需)?(?:交|提交|上传|递交|报送|参加|出席|完成|办理|回复|核对|填写|领取)/u
const monthPhrase = new RegExp(
  monthName.source + '[ \\t]*' + numeral.source + '[ \\t]*[日号](?!楼|馆|教室|宿舍|线|车|窗口)'
  + '|(?:' + monthName.source + monthPart.source + '?|(?:' + numeral.source + ')?月' + monthPart.source + ')(?:之?内)?'
  + '(?=[ \\t]*(?:' + time.source + '|前|' + monthAction.source + '|$))', 'u',
)
const date = new RegExp(monthPhrase.source + '|' + calendarDate.source + '|' + relativeDate.source, 'u')
// Restrict numeric offsets to ISO 'T' timestamps so 09:00-11:00 remains an interval.
const timestamp = /T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?|\d{2}:\d{2}:\d{2}/
const token = new RegExp(
  '(?<!\\d)(?:(?<relative>' + eventRelative.source + ')|(?<vague>' + unspecified.source + ')'
  + '|(?<elapsed>' + elapsed.source + ')(?:[ \\t]*(?:[的于在][ \\t]*)?(?<elapsedTime>' + time.source + '))?'
  + '|(?<date>' + date.source + ')(?<weekday>' + weekdayLabel.source + ')?'
  + '(?:[ \\t]*(?<time>' + timestamp.source + '|' + time.source + '))?'
  + '|(?<week>' + openWeek.source + ')(?:[ \\t]*(?<weekTime>' + time.source + '))?'
  + '|(?<clock>' + time.source + '))', 'gu',
)
// Read a damaged calendar/clock as one source span before ordinary matching can
// accept a partial date. Never substitute a likely digit or infer its month.
const mixedGlyph = /[IOlioＩＯｌｉｏ]/u
const scanDigit = /[\d０-９IOlioＩＯｌｉｏ]/u.source
const gap = /[ \t\u3000]*/u.source
const scanPair = scanDigit + gap + scanDigit
const scanNumber = scanDigit + '(?:' + gap + scanDigit + ')?'
const scannedDateTime = new RegExp(
  '(?<scan>(?:' + scanPair + gap + scanPair + gap + '年' + gap + ')?'
  + scanNumber + gap + '月' + gap + scanNumber + gap + '[日号]' + gap
  + '(?:(?:' + period.source + ')' + gap + ')?' + scanNumber + gap
  + '(?:[:：]' + gap + scanPair + '|[时点](?:' + gap + scanNumber + '(?:' + gap + '分)?)?))', 'gu',
)

function* timeTokens(text: string) {
  if (!mixedGlyph.test(text)) { yield* text.matchAll(token); return }
  const stamps = text.includes('月') ? [...text.matchAll(scannedDateTime)].filter(m => mixedGlyph.test(m[0])) : []
  let index = 0
  let end = 0
  for (const match of text.matchAll(token)) {
    while (stamps[index] && stamps[index].index <= match.index) {
      const stamp = stamps[index++]
      end = stamp.index + stamp[0].length
      yield stamp
    }
    if (match.index >= end) yield match
  }
  yield* stamps.slice(index)
}

const documentVerb = /(?:提交|上交|递交|报送|上传|下载|核对|打印|复印|整理|出示|准备|携带|带来|带上?|领取|制作|撰写|填写|发送)[ \t]*$/u
const datedDocument = new RegExp(String.raw`^[ \t]*([\p{Script=Han}A-Za-z]{0,26}?)(?:名单|记录|表|清单|报告|照片|材料|文件|证明|申请书|论文|${courseDocumentSuffix.source})(?=$|[\s、，,。；;：:！!？?（(]|和|及|与|或|并|至|截止|请|须|需)`, 'u')
const rangeJoin = /^\s*(?:至|到|[-–—~～])\s*$/u

// Keep the end of a named document for an adjacent list item. A bare
// “提交4月8日报告” is ambiguous, while “4月8日会议记录” names the meeting.
function documentEnd(text: string, start: number, end: number, previous: number) {
  const before = text.slice(Math.max(0, start - 20), start).replace(/(?:参加|出席)[ \t]*$/u, '')
  const after = text.slice(end, end + 50)
  const joined = previous >= 0 && start - previous <= 12 && /^[ \t]*(?:[、和及与]|或者?)[ \t]*$/u.test(text.slice(previous, start))
  const governed = joined || documentVerb.test(before) || /确认[ \t]*$/u.test(before)
  if (!governed && before.trim()) return
  const name = datedDocument.exec(after)
  if (!name || /^(?:之?前|截止|最迟|需要?|应|须|请)|[或并及和与]|提交|上传|完成|回复|参加|结束后|开始前/u.test(name[1])) return
  if (!governed && !/^(?:请|须|需)(?:于|在)[^。；，,;\n]{1,24}前(?:提交|上传|递交|报送)/u.test(after.slice(name[0].length))) return
  if (name[1].startsWith('的') || eventNoun.test(name[1])) return end + name[0].length
}

// Period names such as “提交上周报告” need no explicit event name.
function describesDocument(text: string, start: number, end: number) {
  if (!documentVerb.test(text.slice(Math.max(0, start - 14), start))) return false
  const after = text.slice(end, end + 50).trimStart()
  return /^(?!前|之前|截止|最迟|完成|参加|提交|上传)[\p{Script=Han}A-Za-z]/u.test(after)
}

function resemblesIdentifier(text: string, start: number, rawText: string) {
  if (!mixedGlyph.test(rawText)) return false
  const prefix = text.slice(Math.max(0, start - 12), start)
  const suffix = text.slice(start + rawText.length, start + rawText.length + 12)
  return !/[\d０-９]/u.test(rawText)
    || /(?:[a-zA-Z0-9_]|(?:编号|代码|编码|序列号|学号|型号)\s*[:：#]?\s*)$/u.test(prefix)
    || /^(?:[a-zA-Z0-9_]|\s*(?:材料)?(?:编号|代码|编码|序列号|型号))/u.test(suffix)
}

export function detachedDeadline(text: string, times: LocalTimeMatch[]) {
  const [stamp] = times
  if (times.length !== 1 || !stamp.hasDate || stamp.isRangeEnd) return false
  return /^(?:请)?(?:于|在)?(?:之前|前)(?:弄好|完成|办好|交齐)?(?:[（(](?:日期|时间)?(?:请|需)?核对[）)])?$/u.test(text)
}

const pad = (value: number) => String(value).padStart(2, '0')

function numberOf(value: string) {
  if (/[IOl]/u.test(value)) return NaN
  if (/^\d+$/u.test(value)) return Number(value)
  const digits = '零一二三四五六七八九'
  const text = value.replace(/两/gu, '二').replace(/〇/gu, '零')
  if (!text.includes('十')) return Number([...text].map((c) => digits.indexOf(c)).join(''))
  if (!/^[一二三四五六七八九]?十[一二三四五六七八九]?$/u.test(text)) return NaN
  const [ten, one] = text.split('十')
  return (ten ? digits.indexOf(ten) : 1) * 10 + (one ? digits.indexOf(one) : 0)
}

function clockValue(text: string, periodHint: string) {
  if (text === '中午') return { hour: 12, minute: 0, dayOffset: 0, period: '中午' }
  const match = clock.exec(text)
  if (!match) return null
  let hour = numberOf(match[2])
  const minute = match[5] ? 30 : numberOf(match[3] ?? match[4] ?? '0')
  if (!(hour <= 24 && minute < 60) || (hour === 24 && minute !== 0)) return null
  // “晚上十一点至一点” ends at 01:00, whereas “晚上九点至十一点” ends at 23:00.
  const period = match[1] || (hour < 6 && /晚|夜/u.test(periodHint) ? '' : periodHint)
  if (hour < 12 && /下午|傍晚|晚|夜/u.test(period)) hour += 12
  else if (hour === 12 && /晚|夜/u.test(period)) hour = 24
  else if (period === '中午' && hour < 11) hour += 12
  else if (hour === 12 && /凌晨|清晨|早|上午/u.test(period)) hour = 0
  return { hour: hour % 24, minute, dayOffset: hour === 24 ? 1 : 0, period }
}

const weekdayNumber = (label: string) => '一二三四五六日'.indexOf(label.replace('天', '日')) + 1
const weekdayOf = (date: string) => new Date(date).getUTCDay() || 7

// Compute the month index first. Moving the 31st into February with
// Date.setMonth() would roll the intended date into March.
function resolveMonth(rawDate: string, today: string) {
  const match = /^(本|这|下下?)个?月(.+)[日号]$/u.exec(rawDate.replace(/[ \t]/gu, ''))
  if (!match) return
  const offset = match[1].startsWith('下') ? match[1].length : 0
  const index = Number(today.slice(5, 7)) - 1 + offset
  const year = Number(today.slice(0, 4)) + Math.floor(index / 12)
  const value = year + '-' + pad(index % 12 + 1) + '-' + pad(numberOf(match[2]))
  return isDateOnly(value) && !/^(?:1900-01-01|1970-01-01|9999-12-31)$/u.test(value) ? value : undefined
}

// If the same month next year is closer than this year's past month,
// neither year is safe to assign without review. Preserve the existing
// interval anchors for same-year dates and a December to January range.
function missingYear(raw: string, today: string, anchor?: string, range = false) {
  const match = /^([\d零〇一二两三四五六七八九十]{1,3})\s*(?:月|\/)/u.exec(raw)
  if (!match) return false
  const month = numberOf(match[1])
  if (anchor) {
    const start = Number(anchor.slice(5, 7))
    if (range && start === 12 && month === 1) return false
    if (month >= start && (range || anchor.slice(0, 4) > today.slice(0, 4))) return false
  }
  return month >= 1 && Number(today.slice(5, 7)) - month > 6
}

// If the same day next month is closer than going backwards this month,
// there are two plausible readings. Do not select either one automatically.
function ambiguousMonth(anchor: string, candidate: string) {
  const difference = Number(anchor.slice(8)) - Number(candidate.slice(8))
  if (difference <= 0 || anchor.slice(0, 7) !== candidate.slice(0, 7)) return false
  const days = new Date(Date.UTC(Number(anchor.slice(0, 4)), Number(anchor.slice(5, 7)), 0)).getUTCDate()
  return difference * 2 >= days
}

function resolveDate(rawDate: string, today: string, context?: string, isRangeEnd = false): string | undefined {
  if (monthPhrase.test(rawDate)) return resolveMonth(rawDate, today)
  if (!rawDate || /^(同日|当日)$/u.test(rawDate)) return context
  if (/^(次日|第二天)$/u.test(rawDate)) return context && addDateOnlyDays(context, 1)
  if (rawDate.endsWith('月')) return undefined
  const offset = namedYears.get(rawDate.slice(0, 2))
  if (offset !== undefined) rawDate = (Number(today.slice(0, 4)) + offset) + '年' + rawDate.slice(2)
  rawDate = rawDate.replace(/^[〇零一二三四五六七八九]{4}(?=\s*年)/u, year => [...year].map(numberOf).join(''))
  if (rawDate.startsWith('今')) return today
  if (rawDate.startsWith('明')) return addDateOnlyDays(today, 1)
  if (rawDate.startsWith('后')) return addDateOnlyDays(today, 2)
  if (rawDate === '大后天') return addDateOnlyDays(today, 3)
  const weekday = rawDate.replace(/[ \t]/gu, '').replace('周星期', '周').match(/^(本|这|下下?)(?:个)?(?:周|星期)([一二三四五六日天])$/u)
  if (weekday) {
    const weeks = weekday[1].startsWith('下') ? weekday[1].length : 0
    return addDateOnlyDays(today, weekdayNumber(weekday[2]) - weekdayOf(today) + weeks * 7)
  }
  if (relativeDate.test(rawDate) || /[IOl]/u.test(rawDate)) return undefined
  const parts = rawDate.split(/[年月日号/-]/u).map(part => part.trim()).filter(Boolean).map(numberOf)
  const day = parts.pop()
  const month = parts.pop() ?? Number(context?.slice(5, 7))
  const crossesYear = isRangeEnd && context?.slice(5, 7) === '12' && month === 1
  const year = parts.pop() ?? Number((context ?? today).slice(0, 4)) + Number(crossesYear)
  if (!day || !month) return undefined
  const value = year + '-' + pad(month) + '-' + pad(day)
  return isDateOnly(value) && !/^(?:1900-01-01|1970-01-01|9999-12-31)$/u.test(value) ? value : undefined
}

function exactTime(day: string, time: NonNullable<ReturnType<typeof clockValue>>, zone: string, rawTime: string): string | null {
  const second = rawTime.match(/^T?\d{2}:\d{2}:(\d{2})/u)?.[1] ?? '00'
  const offsetText = rawTime.match(/(?:Z|[+-]\d{2}:?\d{2})$/u)?.[0]
  let local = addDateOnlyDays(day, time.dayOffset) + 'T' + pad(time.hour) + ':' + pad(time.minute) + ':' + second
  const instant = offsetText ? new Date(local + offsetText) : zonedLocalDateTimeToInstant(local, zone)
  if (!instant || Number.isNaN(instant.getTime())) return null
  if (offsetText) local = instantToWallClock(instant, zone).toISOString().slice(0, 19)
  const offset = (Date.parse(local + 'Z') - instant.getTime()) / 60_000
  return local + (offset < 0 ? '-' : '+') + pad(Math.floor(Math.abs(offset) / 60)) + ':' + pad(Math.abs(offset) % 60)
}

// Calendar days preserve the local wall clock, including across offset
// changes. A gap or a repeated clock is unsafe without an explicit offset.
export function shiftedDay(time: LocalTimeMatch, count: string, earlier: boolean, zone: string) {
  const value = time.normalizedValue
  if (!value || time.needsConfirmation || !time.hasDate || !isDateOnly(value.slice(0, 10))
    || /(?:Z|[+-]\d{2}:?\d{2})(?:之前|前)?$/u.test(time.rawText)) return null
  const days = numberOf(count)
  if (!(days > 0 && days < 100)) return null
  const target = addDateOnlyDays(value.slice(0, 10), earlier ? -days : days)
  if (!isDateOnly(target)) return null
  if (time.precision === 'date_only') return target
  const raw = value.slice(11, 19)
  const clock = clockValue(raw, '')
  if (time.precision !== 'exact' || !clock) return null
  const result = exactTime(target, clock, zone, raw)
  if (!result) return null
  const instant = Date.parse(result)
  const local = Date.parse(target + 'T' + raw + 'Z')
  for (const probe of [instant - 86_400_000, instant + 86_400_000]) {
    const offset = instantToWallClock(new Date(probe), zone).getTime() - probe
    const other = local - offset
    if (other !== instant && instantToWallClock(new Date(other), zone).getTime() === local) return null
  }
  return result
}

/** Unmodified source offsets are used by the caller to assign each mention to an action or event. */
export function extractLocalTimes(text: string, referenceTime: Date, timezone: string, inheritedDate?: string, month?: CalendarMonth): LocalTimeMatch[] {
  let today: string | undefined
  const matches: LocalTimeMatch[] = []
  let context = inheritedDate && isDateOnly(inheritedDate) ? inheritedDate : undefined
  let lastPeriod = ''
  let lastDocument = -1
  const tokens = [...timeTokens(text)]
  for (let index = 0; index < tokens.length; index++) {
    const match = tokens[index]
    if (resemblesIdentifier(text, match.index, match[0])) continue
    // Most clauses contain no date. Resolve the reference day only on the first mention.
    today ??= instantToWallClock(referenceTime, timezone).toISOString().slice(0, 10)
    const groups = match.groups!
    const rawDate = groups.date ?? groups.week ?? groups.elapsed ?? ''
    const rawTime = groups.time ?? groups.weekTime ?? groups.elapsedTime ?? groups.clock ?? ''
    const rawText = match[0].trimEnd()
    const relativeDay = relativeDate.test(rawDate) || monthPhrase.test(rawDate)
    const end = match.index + rawText.length
    const subject = (groups.week || groups.elapsed || relativeDay || yearLabel.test(rawDate)) && (!rawTime || text[end] === '的')
    const next = tokens[index + 1]
    const range = next && rangeJoin.test(text.slice(end, next.index))
    const titleEnd = groups.date || groups.clock || groups.week
      ? documentEnd(text, match.index, range ? next.index + next[0].length : end, lastDocument) : undefined
    if (titleEnd !== undefined) {
      lastDocument = titleEnd
      if (range) index++
      continue
    }
    if (subject && describesDocument(text, match.index, end)) continue
    const previous = matches.at(-1)
    const between = text.slice(previous?.end ?? 0, match.index)
    const isRangeEnd = !!previous && rangeJoin.test(between)
    if (groups.scan) {
      context = undefined
      lastPeriod = ''
      matches.push({
        start: match.index, end: match.index + rawText.length, rawText, normalizedValue: null, precision: 'vague',
        isAllDay: false, needsConfirmation: true, hasDate: true, hasClock: false, isRangeEnd,
      })
      continue
    }
    if (/[。！？!?\n]/u.test(between) && !/^(?:同日|当日|次日|第二天)$/u.test(rawDate)) context = undefined
    if (!rawDate && monthName.test(between)) context = undefined
    const hint = rawDate.endsWith('晚') ? '晚' : isRangeEnd && !rawDate ? lastPeriod : ''
    const clock = clockValue(rawTime, hint)
    lastPeriod = clock?.period ?? ''
    // A duration lacks its trigger, and a week lacks its day. Both interrupt
    // inherited dates, even if the preceding action has a precise start.
    const unresolved = groups.relative || groups.week || groups.elapsed
    const relative = !!unresolved || relativeDay
    const denied = relative && /(?:不是|并非|不在|不于|不定于)[ \t]*$/u.test(between)
    // Only uninterrupted lists share the preceding date's explicit future year.
    const datedList = previous && /^\s*(?:以?后)?\s*[、,，]\s*$/u.test(between)
    // Compose only for calendar validation. Source offsets and the quoted day stay verbatim.
    const fromHeading = month && /^\d{1,2}\s*[日号]$/u.test(rawDate) && (!previous || previous.monthEvidence)
    const calendar = fromHeading ? month.raw + rawDate : rawDate
    const monthEvidence = fromHeading ? month.quote : !rawDate && context ? previous?.monthEvidence : undefined
    const yearMissing = missingYear(calendar, today, isRangeEnd || datedList ? context : undefined, isRangeEnd)
    const anchor: string | undefined = fromHeading ? undefined : context
    context = unresolved || denied || groups.vague || yearMissing ? undefined : resolveDate(calendar, today, anchor, isRangeEnd)
    const calendarIssue = anchor && context && /^\d{1,2}\s*[日号]$/u.test(calendar)
      && !/(?:提前(?:至|到)|此前|之前|先于)[：:\s]*$/u.test(between) && ambiguousMonth(anchor, context)
      ? '没有写明月份，按上文月份计算会大幅倒推日期' : undefined
    if (calendarIssue) context = undefined
    const weekday = groups.weekday?.match(weekdayLabel)?.[1]
    if (context && weekday && weekdayOf(context) !== weekdayNumber(weekday)) context = undefined
    let normalizedValue: string | null = null
    let precision: LocalTimeMatch['precision'] = relative ? 'relative' : 'vague'
    if (context && clock) {
      if (isRangeEnd && !rawDate && previous?.precision === 'exact' && previous.normalizedValue && !clock.dayOffset) {
        context = previous.normalizedValue.slice(0, 10)
        const startClock = previous.normalizedValue.slice(11, 16)
        if (pad(clock.hour) + ':' + pad(clock.minute) < startClock) context = addDateOnlyDays(context, 1)
      }
      normalizedValue = exactTime(context, clock, timezone, rawTime)
      if (normalizedValue) precision = 'exact'
    } else if (context && !rawTime && !relative) {
      normalizedValue = context
      precision = 'date_only'
    }
    matches.push({
      start: match.index, end: match.index + rawText.length, rawText,
      normalizedValue, precision, isAllDay: precision === 'date_only',
      ...(yearMissing ? { yearMissing } : {}),
      ...(monthEvidence ? { monthEvidence } : {}),
      ...(calendarIssue ? { calendarIssue } : {}),
      needsConfirmation: normalizedValue === null, hasDate: !!rawDate, hasClock: !!clock, isRangeEnd,
    })
  }
  return matches
}
