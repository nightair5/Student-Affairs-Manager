import type { ScopedAction } from './noticeScope'

// Read the place before removing the leading 在/到. A statement about
// holding a meeting (将在…举行) need not contain any place at all.
const beforeAction = /(?:在|到|赴|去)([^在，；：:]{1,24}?)(?=参加|出席|举行|召开)/u

export function venueBeforeAction(line: string) {
  const place = beforeAction.exec(line)?.[1]
  if (!place || /参加|出席|举行|召开|提交|上传|暂定|另行|待定|或|再到|改至/u.test(place)) return
  return place
}

// A labelled attribute can only extend an adjacent event. Do not absorb
// another instruction, an alternative or a date into its location.
const building = /(?:楼|厅|馆|门|机房|教室|实验室|会议室|室|礼堂|操场|中心|广场)(?:\s*[A-Za-z0-9-]{1,10})?$/u

function campusPlace(text: string) {
  return /^[\p{Script=Han}\dA-Za-z -]{1,32}$/u.test(text) && building.test(text)
}

export function labelledVenue(line: string) {
  const value = /^地点\s*(?:[：:]|为|在)\s*(.+)$/u.exec(line)?.[1]
  if (!value || /(?:改为|另行|待通知|提交|上传|参加|请|分别)/u.test(value)) return
  if (campusPlace(value) || value.split(/[、或]/u).every(campusPlace)) return value
}

function uncertainPlace(value: string) {
  return /或|、|暂定|待定|拟定/u.test(value)
    || value.split(/[和与及]/u).some((part, index, parts) => index < parts.length - 1 && campusPlace(part))
}

export function hasVenueQuestion(line: string, separate: boolean) {
  const compact = line.replace(/\s+/gu, '')
  if (separate && labelledVenue(line)) return true
  const place = beforeAction.exec(compact)?.[1] ?? /(?:在|到|赴|去)([^在，；：:]{1,24})$/u.exec(compact)?.[1]
  return !!place && (uncertainPlace(place) || separate && campusPlace(place))
}

export function bindVenue(owner: ScopedAction, value: string, quote: string) {
  const compact = value.replace(/\s+/gu, '')
  if (uncertainPlace(value) || owner.venueNote || owner.location && owner.location.replace(/\s+/gu, '') !== compact) {
    owner.venueNote = quote
    owner.venueConflict = true
    delete owner.location
  } else owner.location = value
}
