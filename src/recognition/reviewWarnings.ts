import type { RecognitionAmbiguity, RecognitionResult } from './types'
import { reviewAudience } from './reviewAudience'

const check = '活动地点待核对'
const pending = '活动地点待通知'
const role = '请核对条件或可选事项'

export function venueReasons(notes: RecognitionAmbiguity[]) {
  return [...new Set(notes.filter(note => note.field === '活动地点')
    .map(note => note.message.includes('的地点待通知') ? pending : check))]
}

// Local venue notes begin with the event's own citation. Other citations
// can refer to a shared heading, so they cannot identify the owner.
export function pendingVenueNote(note: RecognitionAmbiguity, events: RecognitionResult['events']) {
  return events.some(event => event.evidenceIds[0] && event.evidenceIds[0] === note.evidenceIds[0])
}

export function remainingWarnings(result: RecognitionResult, timeReasons: string[],
  events: RecognitionResult['events'], taskEvidence: string[][]) {
  if (result.modelName !== 'local-rules') return timeReasons
  const notes = result.ambiguities
  const places = notes.filter(note => note.field === '活动地点')
  const reasons = timeReasons.filter(reason => {
    if (places.length && (reason === check || reason === pending)) return false
    if (reason !== role || !notes.some(note => note.field === '适用对象')) return true
    return taskEvidence.some(ids => reviewAudience(result, ids))
      || events.some(event => reviewAudience(result, event.evidenceIds))
  })
  return [...reasons, ...venueReasons(places.filter(note => pendingVenueNote(note, events)))]
}
