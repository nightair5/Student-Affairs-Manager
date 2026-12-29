import type { LocalTimeMatch } from './localTime'

export interface CalendarMonth { raw: string; quote: string }

const heading = /^\s*(【)?\s*((?:(?:\d{4}|[〇零一二三四五六七八九]{4}|[今本明去前后])\s*年\s*)?(?:0?[1-9]|1[0-2]|十[一二]?|[一二三四五六七八九])\s*月)份?\s*(?:(?:工作|活动|课程|考试|提交|时间)?安排|日程(?:安排)?|时间表)(?:如下)?\s*(】)?\s*([：:]?)\s*/u
const datedEntry = /^\s*(?:(?:[-*•]|[一二三四五六七八九十\d]+[、.．]|[（(][一二三四五六七八九十\d]+[）)])\s*)?(?:请|须|应|需)?(?:于|在)?\s*\d{1,2}\s*[日号](?!楼|馆|教室|宿舍|线|车|窗口)/u

/** Keep the month separate from the day. A calendar heading cannot
 * supply a day to a bare clock or follow a list into another paragraph. */
export function monthHeadings<T extends { start: number; text: string; breakBefore: string }>(
  input: T[], readTimes: (text: string) => LocalTimeMatch[],
) {
  const anchors = new Map<number, CalendarMonth>()
  const pieces: T[] = []
  let current: CalendarMonth | undefined
  for (const piece of input) {
    const title = heading.exec(piece.text)
    if (/\n\s*\n|[！？!?]/u.test(piece.breakBefore)) current = undefined
    let entry = piece
    if (title && Boolean(title[1]) === Boolean(title[3]) && (title[1] || title[4])) {
      current = { raw: title[2], quote: title[0].trim() }
      const text = piece.text.slice(title[0].length)
      if (!text) continue
      entry = { ...piece, text, start: piece.start + title[0].length }
    }
    if (current) {
      const dated = datedEntry.test(entry.text)
      if (dated) anchors.set(entry.start, current)
      // A comma can introduce a detail of this entry. A self-contained
      // date or an unrelated new line ends the month even after a range.
      if ((!dated && !/^[，,]$/u.test(entry.breakBefore))
        || readTimes(entry.text).some(t => t.hasDate && !/^\d{1,2}\s*[日号]/u.test(t.rawText))) current = undefined
    }
    pieces.push(entry)
  }
  return { pieces, anchors }
}
