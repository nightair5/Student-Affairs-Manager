import { isBackground } from './localActions'
import type { LocalTimeMatch } from './localTime'
import type { ScopedAction } from './noticeScope'

const attendance = /^(?:(?:本|该)(?:活动|次活动|场活动))?(?:是否参加自愿|自愿(?:报名|参加)|(?:参加|报名)自愿)$/u
const carry = /^(?:参加者|参与者|参会人员|参与人员)?(?:可(?:以)?自带.{1,32}|.{1,32}可(?:以)?自带|.{1,32}为可选材料|有.{1,32}就带(?:上)?)$/u
const venue = /^(?:在|地点[：:]?)?\s*((?:机房|教室|实验室|会议室|活动室|报告厅|图书馆|教学楼|实验楼|综合楼|\d+号楼)(?:\s*[A-Za-z\d-]{1,10})?)\s*(?:举行|召开)?$/u

function carryNote(raw: string) {
  const text = raw.replace(/\s+/gu, '')
  return carry.test(text) && !isBackground(text)
    && !/另一|其他|其它|别的|下次|下场|不准|不可|必须|须携|提交|上传|填写|签到|报送|缴费|截止/u.test(text)
}

function fragments(text: string) {
  return text.split(/[，,。；;！？!?]/u).map(part => part.trim()).filter(Boolean)
}

// A voluntary attendance decision and a note about what to bring are distinct.
// Only join a single short event whose entire surrounding text is accounted for.
// The event description and its quote carry the note; no task owns this material.
export function bindEventContext(
  source: string, actions: ScopedAction[], readTimes: (text: string) => LocalTimeMatch[],
): ScopedAction[] {
  const quote = source.trim()
  if (quote.length > 500 || /[\r\n]/u.test(quote)) return actions
  const events = actions.filter(action => action.kind === 'event')
  if (events.length !== 1) return actions
  const [event] = events
  const start = quote.indexOf(event.quote)
  if (start < 0 || start !== quote.lastIndexOf(event.quote)) return actions
  // Only fold a parser-generated "bring" action when the entire clause is
  // independently identifiable as an optional note, without its own deadline.
  if (actions.some(action => action !== event && (action.verb !== '带' || action.times.length
    || !carryNote(action.quote)))) return actions

  const invitation = event.quote.match(/^(?:想|愿意)参加([^，,。；;]{1,60})的(?:同学)?可(?:以)?(?:去|来)$/u)
  const suffix = quote.slice(start + event.quote.length)
  const prefixParts = fragments(quote.slice(0, start))
  const suffixParts = fragments(suffix)
  if (!invitation && !prefixParts.length && !suffixParts.length) return actions
  let optional = event.optional || !!invitation
  let times = event.times
  let location = event.location
  for (const parts of [prefixParts, suffixParts]) {
    for (const [index, part] of parts.entries()) {
      if (carryNote(part) && !readTimes(part).length) continue
      const compact = part.replace(/\s+/gu, '')
      if (index && carryNote(parts[index - 1]) && /^(?:不是必须|没有也没事|不作硬性要求)$/u.test(compact)) continue
      if (parts !== suffixParts) return actions
      if (attendance.test(compact)) {
        if (/必须|务必|必到|须参加|须出席/u.test(event.quote)) return actions
        optional = true
        continue
      }
      if (index || times.length || !/^\s*[，,：:]/u.test(suffix)) return actions
      const found = readTimes(part)
      if (found.length !== 1 || found[0].start !== 0 || !found[0].hasDate) return actions
      const place = part.slice(found[0].end).match(venue)?.[1]
      if (!place || location && place !== location) return actions
      times = found
      location = place
    }
  }
  const title = invitation?.[1].trim() || event.title
  return [{ ...event, title, object: title, quote, optional, times, location }]
}
