import { revisionPattern } from './localActions'
import { extractLocalTimes } from './localTime'
import type { RecognitionInput } from './pipeline'
import type { RecognitionResult, TaskSuggestionV2, TimePointSuggestionV2 } from './types'

interface LocalSchedule extends Pick<RecognitionResult, 'events' | 'timePoints' | 'ambiguities' | 'evidence'> {
  tasks: TaskSuggestionV2[]
}

const review = /^(?:由)?(导师|指导老师|指导教师)(?:说|预计|拟于|将|会|在|于|近期|近日)*(复核|复审|审阅)(.*)$/u
const uncertain = /近期|近日|待定|未定|未知|未确定|另行通知|不知道|还没定/u
const publication = /(?:发布|公布)(?:的)?(?:时间|日期)|(?:什么时候|啥时候|哪天|何时)(?:发|公布)/u
const excluded = /取消|作废|无需|不用|无须|不必|仅供|供参考|不再|已确定|已经确定/u

export function isPendingPublication(text: string) {
  return publication.test(text) && uncertain.test(text) && !excluded.test(text)
}

export function releaseHours(rawText: string) {
  const match = /^(?:自结果)?(?:发布|公布)(?:后的?|之时起)([1-9]\d{0,2})\s*小时内$/u.exec(rawText)
  return match ? Number(match[1]) : null
}

function releaseDeadline(task: TaskSuggestionV2, point: TimePointSuggestionV2) {
  if (point.precision !== 'relative' || !task.timePointTempIds.includes(point.tempId)
    || !/(?:发布|公布)(?:后|之时起)/u.test(point.rawText)) return false
  // “海报发布后” and “结果发布后” can refer to different triggers even in the same paragraph.
  const before = task.description.split(point.rawText)[0].trimEnd()
  return /(?:^|[在自于，,：:请须应]|结果|名单|务必)$/u.test(before)
}

function adjacent(paragraph: string, quote: string, task: TaskSuggestionV2) {
  const a = paragraph.indexOf(quote)
  const b = paragraph.indexOf(task.description)
  if (a < 0 || b < 0 || a !== paragraph.lastIndexOf(quote) || b !== paragraph.lastIndexOf(task.description)) return false
  const gap = a < b ? paragraph.slice(a + quote.length, b) : paragraph.slice(b + task.description.length, a)
  return /^[，,；;。！!？?\s]+$/u.test(gap)
}

// Keep only explicit third-party dates with a unique, adjacent student action.
function externalDates(input: RecognitionInput, { tasks, timePoints }: LocalSchedule) {
  const dates: Array<{ title: string; quote: string; rawText: string; reply?: TaskSuggestionV2 }> = []
  if (!tasks.length || !uncertain.test(input.content)) return dates
  for (const paragraph of input.content.split(/[\r\n]+/u)) {
    if (!uncertain.test(paragraph) || revisionPattern.test(paragraph)) continue
    const clauses = [...paragraph.matchAll(/[^，,；;。！!？?]+/gu)]
    const local = tasks.filter(task => paragraph.includes(task.description))
    const replies = local.filter(task => /^(?:回复|确认)$/u.test(task.actionVerb)
      && timePoints.some(point => releaseDeadline(task, point)))
    const preparations = local.filter(task => /^(?:准备|弄好|整理|撰写|制作)$/u.test(task.actionVerb))
    if (replies.length !== 1 && preparations.length !== 1) continue
    const releases = clauses.filter(part => publication.test(part[0]))
    const reviews = clauses.filter(part => review.test(part[0].trim()))
    for (const [index, clause] of clauses.entries()) {
      const text = clause[0].trim()
      const match = reviews.length === 1 && review.exec(text)
      const reply = replies.length === 1 && releases.length === 1 && releases[0] === clause ? replies[0] : undefined
      if (!match && !reply) continue
      let quote = text
      let title = text.includes('公布') ? '结果公布' : '结果发布'
      if (match) {
        if (preparations.length !== 1 || reply) continue
        const object = match[3]
        if (object && !/^(?:拟|安排|时间|日期|将|在|近期|近日|计划)/u.test(object)
          && !object.includes(preparations[0].actionObject)) continue
        title = match[1] + match[2]
        const next = clauses[index + 1]
        if (next && excluded.test(next[0])) continue
        if (next && /^(?:具体)?(?:哪天|日期|时间|何时)/u.test(next[0].trim())) {
          quote = paragraph.slice(clause.index, next.index + next[0].length).trim()
        }
      } else if (!reply || !(/结果|名单/u.test(text)
        || (/^(?:发布|公布)/u.test(text) && /结果|名单/u.test(reply.description)))) continue
      if (!uncertain.test(quote) || excluded.test(quote) || quote.length > 160) continue
      if (!adjacent(paragraph, quote, reply ?? preparations[0])) continue
      const times = extractLocalTimes(quote, input.referenceTime, input.timezone)
      if (times.some(time => time.hasClock || time.hasDate || time.precision !== 'vague')) continue
      const rawText = match && times.length ? quote.slice(times[0].start, times[times.length - 1].end) : quote
      dates.push({ title, quote, rawText, reply })
    }
  }
  return dates
}

/** Do not turn the review into a deadline or the release into a prerequisite Task. */
export function addExternalTiming(input: RecognitionInput, graph: LocalSchedule, cite: (quote: string) => string) {
  const { tasks, events, timePoints, ambiguities, evidence } = graph
  for (const { title, quote, rawText, reply } of externalDates(input, graph)) {
    if (timePoints.length >= 60 || evidence.length >= 120 || ambiguities.length >= 30
      || (!reply && tasks.length + events.length >= 20)) return { overflow: true }

    const evidenceIds = [cite(quote)]
    const tempId = 'time-' + (timePoints.length + 1)
    timePoints.push({
      tempId, type: reply ? 'result_announcement' : 'event_start', rawText, normalizedValue: null,
      precision: 'vague', timezone: input.timezone, isAllDay: false, needsConfirmation: true, selected: false,
      relatedTaskTempIds: reply ? [reply.tempId] : [], relatedMaterialTempIds: [], evidenceIds, confidence: 0.4,
    })
    ambiguities.push({
      id: 'ambiguity-' + (ambiguities.length + 1), field: title + '时间', evidenceIds, options: [],
      message: reply ? title + '时间尚未确定，请在收到结果后核对回复期限。' : title + '的时间尚未确定，请留意后续通知。',
    })
    if (reply) {
      for (const point of timePoints) {
        if (releaseDeadline(reply, point)) {
          point.evidenceIds = [...new Set([...point.evidenceIds, ...evidenceIds])]
          const hours = releaseHours(point.rawText)
          const deadline = ambiguities.find(a => a.field === reply.title + '截止时间'
            && a.evidenceIds.some(id => reply.evidenceIds.includes(id)) && a.message.includes(point.rawText))
          if (deadline && hours) {
            deadline.field = reply.actionVerb + '截止时间'
            deadline.message = '请在' + title + '后' + hours + '小时内' + reply.actionVerb + '，从实际公布时刻算起。'
            deadline.evidenceIds = point.evidenceIds
          }
        }
      }
      reply.timePointTempIds.push(tempId)
    } else {
      events.push({
        tempId: 'event-' + (events.length + 1), title, description: quote, evidenceIds,
        startTimePointTempId: tempId, endTimePointTempId: null, location: null,
        selected: false, confidence: 0.8, inferenceLevel: 'explicit',
      })
    }
  }
  return { overflow: false }
}
