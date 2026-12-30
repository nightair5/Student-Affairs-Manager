// A participant's arrival is an event. Keep a separately stated check-in as
// a task. Do not infer a date, venue or attendee from another part of a notice.
const unsafe = /取消|更正|调整|暂缓|暂停|暂定|推迟|延期|改为|变更|不|未|无须|无需|禁止|请勿|可选|自愿|选择|如[果有]|若|拟于|是否|可能|或许|能否|愿意|有意|可以|有空|报名|预约|申请|截止|之前|提前|以后|后再|回复|意愿|通知书|[?？]/u
const separateWork = /提交|上传|领取|发放|准备|交接|携带|出示|带上|主持|组织|负责|安排|通知他人|演示|汇报|填报|填写|登记|核对|核验|签退|签字|记录|拍摄|值班|发言|布置|办理|并交|并带|并做|并写|并去|并在/u
const eventName = /^[\p{Script=Han}A-Za-z0-9]{1,36}(?:说明会|见面会|座谈会|交流会|报告会|培训会|宣讲会|会议|培训|讲座|答辩|开幕式|闭幕式|集合)$/u
const signSuffix = /^(?:[，,、]\s*)?(?:并|并且)?(?:完成)?签到$/u

function attendanceClause(task, point, quote, source) {
  const name = task.actionObject
  if (!eventName.test(name) || /参加|出席|签到|[和及或并]/u.test(name)
      || !quote || quote.length > 240 || !/(?:^|\D)(?:[01]?\d|2[0-3])[:：][0-5]\d$/u.test(point.rawText)
      || !quote.includes(point.rawText)
      || source.split(quote).length !== 2 || source.split(point.rawText).length !== 2
      || /[；;。！!\n]/u.test(quote) || separateWork.test(quote + task.title + task.description)
      || unsafe.test(task.title + task.description)) return
  // Check outside the quote as well. A short excerpt may hide a negation,
  // another obligation or a correction in the same sentence.
  const line = source.split(/[；;。！!\n]/u).find(s => s.includes(quote))
  if (!line || unsafe.test(line) || separateWork.test(line)) return
  const [before, after] = line.split(quote)
  if ((before && !/(?:参加|出席)[\p{Script=Han}A-Za-z0-9]{2,36}(?:[，,]完成签到)?[，,]\s*$/u.test(before)) ||
      (after && !/^[，,]\s*(?:当日|同日)?\d{1,2}[:：]\d{2}[^，,]{0,20}(?:参加|出席)/u.test(after))) return
  const parts = quote.split(point.rawText)
  if (parts.length !== 2 || /参加|出席|签到|可$|[，,]/u.test(parts[0])) return
  const match = /^(?:再|请|务必)?(?:(?:在|到|前往)([\p{Script=Han}A-Za-z0-9]{1,18}))?(参加|出席)(.+)$/u.exec(parts[1])
  if (!match || !match[3].startsWith(name) || /参加|出席|签到|并|后|前|或|再|请|须|可$|带领|陪同/u.test(match[1] || '')) return
  const [, location, verb, rest] = match
  const suffix = rest.slice(name.length)
  const checkIn = name.endsWith('集合') && signSuffix.test(suffix)
  const core = verb + name
  const title = task.title.split(core)
  if (title.length !== 2 || (title[0] && (!location || !['到' + location, '在' + location, '前往' + location].includes(title[0])))) return
  if (checkIn) {
    if (!signSuffix.test(title[1]) || !['参加', '参加并签到', '参加并完成签到'].includes(task.actionVerb)) return
  } else if (suffix || title[1] || task.actionVerb !== verb || task.description.includes('签到')) return
  return { location: location || null, checkIn }
}

// Called before the normalizer filters pure attendance tasks. Its usual
// reference cleanup removes those task IDs from the retained event starts.
export function alignAttendance({ tasks, events, points, materials, evidence, source }) {
  if (unsafe.test(source)) return
  const claimed = new Set([...tasks, ...events, ...points, ...materials].map(item => item.tempId))
  let serial = 1
  for (const task of tasks) {
    if (events.length >= 30 || task.inferenceLevel !== 'explicit' || task.hierarchyType !== 'task'
        || task.parentTempId || task.dependencyTempIds.length || task.materialTempIds.length
        || task.completionCriteria.length || task.timePointTempIds.length !== 1 || task.evidenceIds.length !== 1
        || tasks.some(t => t !== task && (t.tempId === task.tempId || t.parentTempId === task.tempId
          || t.dependencyTempIds.includes(task.tempId) || t.evidenceIds.includes(task.evidenceIds[0])
          || t.timePointTempIds.includes(task.timePointTempIds[0]) || t.actionObject.includes(task.actionObject)
          || task.actionObject.includes(t.actionObject)))
        || materials.some(m => m.relatedTaskTempIds.includes(task.tempId))) continue
    const links = points.filter(p => p.tempId === task.timePointTempIds[0] || p.relatedTaskTempIds.includes(task.tempId))
    if (links.length !== 1) continue
    const [point] = links
    if (point.tempId !== task.timePointTempIds[0] || point.type !== 'event_start' || point.needsConfirmation
        || !point.normalizedValue || point.precision !== 'exact' || point.relatedMaterialTempIds.length
        || point.relatedTaskTempIds.length !== 1 || point.relatedTaskTempIds[0] !== task.tempId
        || point.evidenceIds.length !== 1 || point.evidenceIds[0] !== task.evidenceIds[0]
        || events.some(e => e.startTimePointTempId === point.tempId || e.endTimePointTempId === point.tempId
          || e.evidenceIds.includes(task.evidenceIds[0]) || e.title.includes(task.actionObject)
          || task.actionObject.includes(e.title))) continue
    const ref = evidence.get(task.evidenceIds[0])
    const match = attendanceClause(task, point, ref?.quote, source)
    if (!match || (match.checkIn && tasks.some(t => t !== task && /签到/u.test(t.title + t.actionObject)))) continue
    while (claimed.has('event-attendance-' + serial) || evidence.has('event-attendance-' + serial)) serial++
    events.push({ tempId: 'event-attendance-' + serial++, title: task.actionObject, description: ref.quote,
      location: match.location, startTimePointTempId: point.tempId, endTimePointTempId: null,
      evidenceIds: [ref.id], confidence: Math.min(0.7, task.confidence, point.confidence, ref.confidence),
      inferenceLevel: 'strong_inference', selected: false })
    if (match.checkIn) {
      task.actionVerb = '完成'
      task.actionObject += '签到'
      task.title = task.actionVerb + task.actionObject
      task.selected = false
      task.inferenceLevel = 'strong_inference'
      task.userConfirmationRequired = true
    }
  }
}

const pendingPlace = /(?:具体|活动|会议)?(?:教室|地点|会场|场地)(?:另行通知|另行公布|待通知|后续通知|稍后通知|待定|稍后说|后面说|后面再说|之后再说)(?=[。；;！\n]|$)/gu
const venueField = /地点|场地|教室|会场|位置/u

function guardVenue(event, ambiguities, evidence, source) {
  const places = [...source.matchAll(pendingPlace)]
  if (places.length !== 1 || !event.title || source.split(event.title).length !== 2) return
  const phrase = places[0][0]
  if (source.split(phrase).length !== 2) return
  const [before, after] = source.split(phrase)
  if (!/[，,。；;！\n]\s*$/u.test(before) && !before.trimEnd().endsWith(event.title)) return
  const lead = before.replace(/[，,。；;！\n]\s*$/u, '').split(/[。；;！\n]/u).at(-1)
  if (!lead.includes(event.title) || lead.length > 200 || /材料|提交|领取|办理|集合点|报名|签到地点/u.test(lead)
      || /地点|教室|会场|场地|改为|确定在|定在/u.test(after)
      || (event.location && !phrase.includes(event.location))) return
  const refs = event.evidenceIds.map(id => evidence.get(id)).filter(ref => ref?.quote && source.includes(ref.quote))
  if (!refs.some(ref => ref.quote.includes(event.title))) return
  const ref = [...evidence.values()].find(e => e.quote?.includes(phrase) && source.includes(e.quote))
  if (!ref) return
  const id = 'venue-' + event.tempId.slice(0, 80)
  if (!ambiguities.some(a => venueField.test(a.field) && !/时间|日期/u.test(a.field))) {
    if (ambiguities.length >= 30 || ambiguities.some(a => a.id === id)) return
    ambiguities.push({ id, field: '活动地点', message: '原文写的是“' + phrase + '”，请在收到通知后核对具体地点。',
      options: [], evidenceIds: [ref.id] })
  }
  // A fragment such as “教室后面” can be a location in a different sentence.
  // Only clear it when it is a fragment of this exact postponement clause.
  if (event.location && event.description?.includes(event.location)) {
    event.description = source.slice(before.lastIndexOf(lead), before.length + phrase.length)
  }
  event.location = null
  event.selected = false
}

const host = /(导师|老师|学院|评委|专家组|委员会|主办方)(?:说|将|会|拟于|安排|统一|组织|集中|进行|近期|近日|这几天){0,5}(复核|核查|审核|评审)/u
const vagueDate = /^(?:近期|近日|这几天)$/u
const noticeDate = /^(?:具体)?(?:日期|时间|哪天)(?:另行通知|待通知|后续通知|到时群里说|等群里通知|尚未确定)$/u

function guardHostStart(event, tasks, points, evidence, source) {
  const match = host.exec(source)
  if (!match || !event.title.includes(match[1]) || !event.title.includes(match[2])
      || source.split(match[2]).length !== 2 || event.endTimePointTempId
      || !event.evidenceIds.some(id => evidence.get(id)?.quote?.includes(match[0]))) return
  const line = source.split(/[。；;！\n]/u).find(s => s.includes(match[0]))
  const clause = line?.split(/[，,]/u).find(s => s.includes(match[0]))
  if (!clause || !clause.startsWith(match[0]) || /之前|截止|[前后]完成|提交|必须|准备|需|请|[0-9]|[周月日]内|不|未|无需|暂停|取消/u.test(clause)) return
  const available = points.filter(p => p.normalizedValue === null && p.needsConfirmation && p.precision === 'vague'
    && ['task_deadline', 'event_start'].includes(p.type) && p.rawText && line.includes(p.rawText)
    && source.split(p.rawText).length === 2 && p.evidenceIds.some(id => {
      const quote = evidence.get(id)?.quote
      return quote?.includes(p.rawText) && source.includes(quote) && event.evidenceIds.includes(id)
    }))
  const dates = available.filter(p => vagueDate.test(p.rawText) && clause.includes(p.rawText))
  if (dates.length !== 1 || available.length > 2 || !available.some(p => p.tempId === event.startTimePointTempId)) return
  const [date] = dates
  const note = available.find(p => p !== date)
  if (note && (!noticeDate.test(note.rawText) || note.type !== 'event_start'
      || !line.replaceAll('，', ',').endsWith(clause + ',' + note.rawText))) return
  const ids = new Set(available.map(p => p.tempId))
  const related = tasks.filter(task => task.timePointTempIds.some(id => ids.has(id))
    || available.some(p => p.relatedTaskTempIds.includes(task.tempId)))
  if (related.length !== 1 || !/^(?:准备|备好|弄好|整理|完成)$/u.test(related[0].actionVerb)
      || !related[0].evidenceIds.some(id => {
        const quote = evidence.get(id)?.quote
        return quote?.includes(related[0].actionVerb) && source.includes(quote) && !quote.includes(date.rawText)
      }) || available.some(p => p.relatedMaterialTempIds.some(id => !related[0].materialTempIds.includes(id)))) return
  // An announcement about a still unknown date refers to the same review.
  // Retain every quote and ambiguity, but only one start for this event.
  const refs = [...new Set(available.flatMap(p => p.evidenceIds))]
  if (refs.length > 20) return
  if (note) points.splice(points.indexOf(note), 1)
  Object.assign(date, { type: 'event_start', selected: false, relatedTaskTempIds: [], relatedMaterialTempIds: [], evidenceIds: refs })
  event.startTimePointTempId = date.tempId
  event.selected = false
  related[0].timePointTempIds = related[0].timePointTempIds.filter(id => !ids.has(id))
  related[0].selected = false
}

export function guardMeetingDetails({ tasks, events, points, ambiguities, evidence, source }) {
  if (events.length !== 1 || /取消|更正|改期|改为|变更|不再|推迟|延期|假如|如果|是否|并非|[?？]/u.test(source)) return
  guardVenue(events[0], ambiguities, evidence, source)
  guardHostStart(events[0], tasks, points, evidence, source)
}
