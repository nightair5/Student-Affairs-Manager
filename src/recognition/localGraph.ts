import { clockConflict, holdForReview } from './timingNotes'
import { implicitRequirements } from './implicitRequirements'
import type { WithdrawalNote } from './withdrawn'
import { distinctActions } from './repeatedActions'
import { meetingAudience, meetingMaterialReminder } from './linkedActions'
import type { RecognitionInput } from './pipeline'
import type { RecognitionResult, TaskSuggestionV2 } from './types'
import { addExternalTiming } from './externalTiming'
import { deadlineType } from './localActions'
import { canRoute } from './deliveryChannel'
import { timeQuestion } from './uncertainFacts'
import { scopeNotice, type ScopedAction } from './noticeScope'
import { addDateOnlyDays, instantToWallClock } from '../lib/timeSemantics'

// The tokenizer keeps relative words unresolved: they can name a document,
// a proposed change or a time window. Resolve only a whole-day instruction
// after the action and its owner are known. Never assign a default clock.
function explicitDay(input: RecognitionInput, action: ScopedAction, time: ScopedAction['times'][number]) {
  if (action.times.length !== 1 || action.previousDates?.length || time.proposed || time.precision !== 'relative'
    || !/^(?:今天|今日|明天|明日|后天|后日)$/u.test(time.rawText)) return time
  const quote = action.quote.replace(/[ \t]/gu, '')
  const at = quote.indexOf(time.rawText)
  if (at < 0 || !/^(?:通知[：:]|提醒[：:]|[\d一二三四五六七八九十]+[.、])?请?(?:大家|全体同学|同学们)?请?(?:务必)?[于在]?$/u.test(quote.slice(0, at))) return time
  const instruction = quote.slice(at + time.rawText.length).replace(/^(?:请|务必|准时|按时|须|需)/u, '')
  const title = action.title.replace(/[ \t]/gu, '')
  const venue = action.location?.replace(/[ \t]/gu, '')
  if (instruction !== title && !(venue && instruction === '在' + venue + title)) return time
  const index = input.content.indexOf(action.quote)
  if (index < 0 || input.content.indexOf(action.quote, index + 1) >= 0) return time
  // A neighbouring qualifier may be outside the action's evidence span.
  const before = input.content.slice(Math.max(0, index - 32), index)
  const after = input.content.slice(index + action.quote.length, index + action.quote.length + 48)
  const pending = /暂定|未定|未确定|没定|待定|待通知|另行通知|延期|推迟|取消|改期|改为|调整|可能/u
  const preceding = before.match(/([^，,；;。\n]{1,16})[，,：:]\s*$/u)?.[1]
  const following = after.match(/^[，,；;。\s]+([^，,；;。\n]{1,24})/u)?.[1]
  if (/^\s*[？?]/u.test(after) || (preceding && pending.test(preceding))
    || (following && pending.test(following) && !/[今明后][天日]/u.test(following))) return time
  const day = instantToWallClock(input.referenceTime, input.timezone).toISOString().slice(0, 10)
  const normalizedValue = addDateOnlyDays(day, '今明后'.indexOf(time.rawText[0]))
  return { ...time, normalizedValue, precision: 'date_only' as const, isAllDay: true, needsConfirmation: false }
}

/** Build every relationship from the same scoped action. Never import guessed dates
 * from the legacy preview parser or assign a time to an unrelated task. */
export function localGraph(input: RecognitionInput) {
  const tasks: TaskSuggestionV2[] = []
  const events: RecognitionResult['events'] = []
  const materials: RecognitionResult['materials'] = []
  const timePoints: RecognitionResult['timePoints'] = []
  const withdrawals: WithdrawalNote[] = []
  const evidence: RecognitionResult['evidence'] = []
  const ambiguities: RecognitionResult['ambiguities'] = []
  const unresolved: string[] = []
  const { distinct: actions, repeats } = distinctActions(scopeNotice(input.content, input.referenceTime, input.timezone, withdrawals, unresolved))
  if (!actions.length && !withdrawals.length) {
    const implicit = implicitRequirements(input.content, input.referenceTime, input.timezone)
    if (implicit) {
      const checklist = implicit.kind === 'review'
      ambiguities.push({
        id: 'ambiguity-1', field: checklist ? '办理材料' : '交付推断', options: [], evidenceIds: [cite(implicit.quote)],
        message: checklist ? '通知写明“' + implicit.quote + '”，请核对是否适用及办理方式。' : '通知只列出清单和期限，请核对是否需要交付。',
      })
      if (!checklist) actions.push(implicit)
    }
  }
  const audience = meetingAudience(input.content, actions)
  let overflow = false
  const labels = new Map<string, string>()
  function cite(raw: string, field: 'description' | 'milestone' = 'description') {
    const quote = raw.slice(0, 500)
    const prior = evidence.find(entry => entry.quote === quote && entry.field === field)
    if (prior) return prior.id
    const id = 'evidence-' + (evidence.length + 1)
    evidence.push({ id, sourceId: 'pending-source', quote, quotedText: quote, field, extractionMethod: 'demo', confidence: 0.8 })
    return id
  }

  for (const action of actions) {
    if (tasks.length + events.length >= 20) { overflow = true; break }
    const taskId = 'task-' + (tasks.length + 1)
    const isEvent = action.kind === 'event'
    const inferenceLevel = action.optional ? 'optional_suggestion' : action.inferred ? 'strong_inference' : 'explicit'
    const selected = inferenceLevel === 'explicit' && !action.conditional && !audience && !action.reviewWithdrawal
    const optionalDelivery = action.optional && (canRoute(action) || action.verb === '填写')
    const deliveryReview = typeof action.reviewWithdrawal === 'object' && action.reviewWithdrawal
    const evidenceIds = [cite(action.quote)]
    if (action.contextQuote) evidenceIds.push(cite(action.contextQuote))
    if (deliveryReview && deliveryReview.deliveryQuote !== action.quote) evidenceIds.push(cite(deliveryReview.deliveryQuote))
    if (action.stage) {
      evidenceIds.push(cite(action.stage.title, 'milestone'))
      if (!isEvent) labels.set(taskId, action.stage.title)
    }
    const roleQuote = action.roleQuote && !action.quote.includes(action.roleQuote) ? action.roleQuote : undefined
    if (roleQuote) {
      const id = cite(roleQuote)
      if (!evidenceIds.includes(id)) evidenceIds.push(id)
    }
    if (audience) {
      const audienceId = cite(audience)
      if (!evidenceIds.includes(audienceId)) evidenceIds.push(audienceId)
      if (action === actions[0]) ambiguities.push({ id: 'ambiguity-1', field: '适用对象',
        message: '请核对是否适用：' + audience, options: [], evidenceIds: [audienceId] })
    } else if (action.conditional || action.optional && !deliveryReview) {
      ambiguities.push({ id: 'ambiguity-' + (ambiguities.length + 1), field: '适用对象',
        message: '请核对是否适用：' + (roleQuote ? roleQuote + ' · ' + action.title : action.quote).slice(0, 200), options: [], evidenceIds })
    }
    if (action.previousDates?.length) {
      const field = isEvent ? '原活动时间' : '原截止时间'
      const next = action.times.length === 1 && !action.times[0].needsConfirmation ? action.times[0] : undefined
      const derived = next?.calendarShift && next.normalizedValue?.slice(0, 19).replace('T', ' ').replace(/:00$/u, '')
      const current = !next ? '新时间待确认' : derived ? '按“' + next.rawText + '”推算为 ' + derived + '，请核对'
        : '请核对新时间“' + next.rawText + '”'
      ambiguities.push({ id: 'ambiguity-' + (ambiguities.length + 1), field, options: [], evidenceIds,
        message: '“' + action.title + '”的时间已更正，' + field + '“' + action.previousDates.join('、').slice(0, 180) + '”不再生效，' + current + '。' })
    }
    if (action.channelReview) ambiguities.push({
      id: 'ambiguity-' + (ambiguities.length + 1), field: '提交渠道', options: [],
      message: '“' + action.title + '”的提交渠道有多个选项或尚未明确，请核对原文。', evidenceIds: [...new Set([cite(action.channelReview), ...evidenceIds])],
    })
    const channel = action.channel && action.channel.quote.slice(0, 500).includes(action.channel.name) ? action.channel : undefined
    const itemMaterials = action.materials.slice(0, Math.min(20, 60 - materials.length)).map((item, index) => {
      const destination = item.channel === undefined ? channel : item.channel
      return {
        tempId: 'material-' + (materials.length + index + 1), name: item.name, required: !item.conditional && !optionalDelivery,
        formatRequirements: [...new Set(item.format)].slice(0, 10), namingRequirements: item.naming ?? [],
        quantity: selected && !item.conditional && action.materials.length === 1 ? item.quantity ?? null : null,
        submissionChannel: destination?.name ?? null, relatedTaskTempIds: [taskId],
        evidenceIds: [...new Set([cite(item.quote), ...(item.fieldQuotes ?? []).map(q => cite(q)),
          ...(destination ? [cite(destination.quote)] : [])])],
        confidence: 0.8, selected: selected && !item.conditional,
      }
    })
    if (itemMaterials.length < action.materials.length) overflow = true
    materials.push(...itemMaterials)
    const choices = new Set(action.materials.filter(item => item.choice).map(item => item.quote))
    for (const quote of choices) {
      const options = action.materials.filter(item => item.choice && item.quote === quote).map(item => item.name)
      if (options.length < 2 || options.length > 12) continue
      ambiguities.push({ id: 'ambiguity-' + (ambiguities.length + 1), field: '材料选择',
        message: '请从以下材料中选一项：' + options.join('、').slice(0, 400), options, evidenceIds: [cite(quote)] })
    }
    const materialTempIds = itemMaterials.map(item => item.tempId)
    const range = action.times.length === 2 && action.times[1].isRangeEnd
    const conflict = action.times.length > 1 && !range
    const timePointTempIds: string[] = []
    const problem = clockConflict(action.quote, input.timezone, isEvent, range)
    const mentions = (!isEvent && range ? action.times.slice(1) : action.times.slice(0, 2))
      .map(time => selected && !problem ? explicitDay(input, action, time) : time)
    for (const [index, original] of mentions.entries()) {
      const time = problem ? holdForReview(original) : original
      const tempId = 'time-' + (timePoints.length + 1)
      const needsConfirmation = conflict || time.needsConfirmation
      const anchors = [time.monthEvidence, time.calendarEvidence].flatMap(quote => quote ? [cite(quote)] : [])
      const timeEvidence = anchors.length ? [...new Set([...evidenceIds, ...anchors])] : evidenceIds
      timePointTempIds.push(tempId)
      timePoints.push({
        tempId, type: isEvent && index === 1 && range ? 'event_end' : deadlineType(action),
        rawText: time.rawText.slice(0, 160), normalizedValue: time.normalizedValue,
        precision: time.precision, isAllDay: time.isAllDay, timezone: input.timezone,
        needsConfirmation, selected: !needsConfirmation && !deliveryReview && !optionalDelivery,
        relatedTaskTempIds: isEvent ? [] : [taskId],
        relatedMaterialTempIds: materialTempIds,
        evidenceIds: timeEvidence,
        confidence: needsConfirmation ? 0.4 : 0.9,
      })
      if (problem) {
        if (index === 0) ambiguities.push({
          id: 'ambiguity-' + (ambiguities.length + 1), field: '时间含义', options: [], evidenceIds: timeEvidence,
          message: '“' + action.title + '”' + problem,
        })
      } else if (original.proposed) {
        ambiguities.push({
          id: 'ambiguity-' + (ambiguities.length + 1), field: '暂定时间', options: [], evidenceIds: timeEvidence,
          message: '“' + action.title + '”的“' + time.rawText + '”尚未确定，请核对后采用。',
        })
      } else if (needsConfirmation) timeQuestion(time, action.title, isEvent, timeEvidence, ambiguities)
    }
    if (isEvent) {
      if (action.venueNote) ambiguities.push({
        id: 'ambiguity-' + (ambiguities.length + 1), field: '活动地点', options: [],
        message: action.venueConflict ? '“' + action.title + '”的地点还不能确定，请核对原文。'
          : '“' + action.title + '”的地点待通知，请留意后续安排。',
        evidenceIds: [...new Set([...evidenceIds, cite(action.venueNote)])],
      })
      events.push({
        tempId: 'event-' + (events.length + 1), title: action.title, description: action.quote.slice(0, 500),
        location: action.location ?? null, evidenceIds, startTimePointTempId: timePointTempIds[0] ?? null,
        endTimePointTempId: range ? timePointTempIds[1] : null, confidence: 0.8, inferenceLevel,
        selected: selected && !problem && mentions.length > 0 && !conflict && mentions.every(time => !time.needsConfirmation),
      })
      continue
    }

    const prior = action.after && tasks.filter(t => t.title === action.after?.title && t.description === action.after.quote)
    const required = itemMaterials.filter(item => item.required).map(item => item.name)
    tasks.push({
      tempId: taskId, hierarchyType: 'task', parentTempId: null, title: action.title,
      actionVerb: action.combinedVerb ?? action.verb, actionObject: action.object, description: action.quote.slice(0, 800),
      completionCriteria: required.length ? ['按通知要求完成，并核对' + required.join('、')] : ['已完成通知要求且结果可核验'],
      estimatedMinutes: /制作|撰写|论文|报告|初稿|方案/u.test(action.title) ? 120 : 30,
      prioritySuggestion: /紧急|尽快|今天|今日|明天/u.test(action.quote) ? 'high' : 'medium', statusSuggestion: 'todo',
      dependencyTempIds: prior?.length === 1 ? [prior[0].tempId] : [], materialTempIds, timePointTempIds, evidenceIds,
      confidence: selected ? 0.85 : 0.55, userConfirmationRequired: true, inferenceLevel, selected,
    })
  }
  const uniqueWithdrawals = new Map(withdrawals.map(note => [note.quote, note]))
  for (const note of uniqueWithdrawals.values()) {
    if (ambiguities.length >= 30) { overflow = true; break }
    ambiguities.push({ id: 'ambiguity-' + (ambiguities.length + 1), field: note.field ?? '取消说明',
      message: note.message, options: [], evidenceIds: [cite(note.quote)] })
  }
  for (const quote of new Set(unresolved)) {
    if (ambiguities.length >= 30) { overflow = true; break }
    ambiguities.push({ id: 'ambiguity-' + (ambiguities.length + 1), field: '材料归属',
      message: '请核对“' + quote.slice(0, 160) + '”对应哪项任务。', options: [], evidenceIds: [cite(quote)] })
  }
  const extra = addExternalTiming(input, { tasks, events, timePoints, evidence, ambiguities }, cite)
  for (const event of events) {
    const reminder = meetingMaterialReminder(input.content, event.description, events)
    if (!reminder) continue
    if (ambiguities.length >= 30) { overflow = true; break }
    const id = cite(reminder)
    ambiguities.push({
      id: 'ambiguity-' + (ambiguities.length + 1), field: '会前材料', options: [],
      message: '通知提到“' + reminder + '”，请核对会前需要做什么。', evidenceIds: [id, ...event.evidenceIds],
    })
    // Keep the note on the event without changing its description or its clock.
    event.evidenceIds = [...event.evidenceIds, id]
  }
  return { tasks, events, materials, timePoints, evidence, repeats, labels, ambiguities: ambiguities.slice(0, 30), overflow: overflow || extra.overflow }
}
