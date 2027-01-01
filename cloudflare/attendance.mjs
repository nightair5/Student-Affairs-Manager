// A participant's arrival is an event. Keep a separately stated check-in as
// a task. Do not infer a date, venue or attendee from another part of a notice.
const unsafe = /取消|更正|调整|暂缓|暂停|暂定|推迟|延期|改为|变更|不|未|无须|无需|禁止|请勿|可选|自愿|选择|如[果有]|若|拟于|是否|可能|或许|能否|愿意|有意|可以|有空|报名|预约|申请|截止|之前|提前|以后|后再|回复|意愿|通知书|[?？]/u
const separateWork = /提交|上传|领取|发放|准备|交接|携带|出示|带上|主持|组织|负责|安排|通知他人|演示|汇报|填报|填写|登记|核对|核验|签退|签字|记录|拍摄|值班|发言|布置|办理|并交|并带|并做|并写|并去|并在/u
const eventName = /^[\p{Script=Han}A-Za-z0-9]{1,36}(?:说明会|见面会|座谈会|交流会|报告会|培训会|宣讲会|会议|培训|讲座|答辩|开幕式|闭幕式|集合)$/u
const signSuffix = /^(?:[，,、]\s*)?(?:并|并且)?(?:完成)?签到$/u

function attendanceClause(task, point, quote, source, timezone) {
  const name = task.actionObject
  // These nouns stand alone only after an explicit attendance verb. Do not
  // extend the separate rules for associating materials or deadlines.
  if (!eventName.test(name) && (!/^(?:讲座|说明会|答辩|培训|会议|班会|例会|座谈会|宣讲会|报告会|交流会|见面会|开幕式|闭幕式)$/u.test(name)
      || timezone !== 'Asia/Shanghai' || !matchesClock(point, point.rawText))) return
  if (/参加|出席|签到|[和及或并]/u.test(name)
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

function matchesClock(point, token) {
  if (!token || point.needsConfirmation || point.precision !== 'exact' || point.isAllDay
      || point.timezone !== 'Asia/Shanghai' || typeof point.normalizedValue !== 'string'
      || (point.rawText !== token && !(point.type === 'submission_deadline' && point.rawText === token + '前'))) return false
  const raw = /^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]\s*(\d{1,2})[:：](\d{2})$/u.exec(token)
  const iso = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):00(?:\.000)?\+08:00$/u.exec(point.normalizedValue)
  if (!raw || !iso || (raw[1] && raw[1] !== iso[1])) return false
  const date = new Date(point.normalizedValue.slice(0, 19) + 'Z')
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(point.normalizedValue.slice(0, 19))
    && raw.slice(2).every((part, i) => Number(part) === Number(iso[i + 2]))
}

// A single model row can contain attendance plus a material duty. Only
// reinterpret that row when the original sentence, item and clock agree.
function citedOnsiteDuty(task, event, points, materials, evidence, source, timezone) {
  if (timezone !== 'Asia/Shanghai' || materials.length !== 1 || task.materialTempIds.length !== 1
      || task.completionCriteria.length || task.evidenceIds.length !== 1 || task.timePointTempIds.length !== 1
      || task.timePointTempIds[0] !== event.startTimePointTempId || /[并或和及与]|参加|出席/u.test(event.title)) return
  const [material] = materials
  const [id] = task.evidenceIds
  const sameQuote = item => item.evidenceIds.length === 1 && item.evidenceIds[0] === id
  const line = source.trim().replace(/[。！!]$/u, '')
  const quote = evidence.get(id)?.quote
  if (!material.required || material.tempId !== task.materialTempIds[0] || material.relatedTaskTempIds.length !== 1
      || material.relatedTaskTempIds[0] !== task.tempId || !sameQuote(material) || !sameQuote(event)
      || ![line, source.trim()].includes(quote) || source.split(event.title).length !== 2) return
  const [before, after] = line.split(event.title)
  const lead = /^(?:请(?:大家|同学们)?|务必|须)?(?:于|在)?((?:\d{4}年)?\d{1,2}月\d{1,2}[日号]\s*\d{1,2}[:：]\d{2})(?:\s*(?:至|到|[-–—~～])\s*((?:(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]\s*)?\d{1,2}[:：]\d{2}))?(参加|出席)$/u.exec(before)
  const duty = /^[，,]?并(?:且)?(?:现场)?(携带|出示|领取|提交|上交|递交|报送|上传)([\p{Script=Han}A-Za-z0-9]{2,32})$/u.exec(after)
  if (!lead || !duty) return
  const [, from, until, attendanceVerb] = lead
  const [, verb, object] = duty
  if (task.actionVerb !== attendanceVerb || task.actionObject !== event.title + after
      || ![task.actionVerb + task.actionObject, task.actionVerb + event.title].includes(task.title)
      || object !== material.name || /[并或和及与后再]|另行|参加|出席|提交|上传|领取|出示|携带|签到|签字|归还|转交|代交|代领|前往/u.test(object)) return
  const start = points.find(p => p.tempId === event.startTimePointTempId)
  if (start?.type !== 'event_start' || !sameQuote(start) || !matchesClock(start, from)
      || start.relatedTaskTempIds.length !== 1 || start.relatedTaskTempIds[0] !== task.tempId
      || start.relatedMaterialTempIds.some(mid => mid !== material.tempId)) return
  if (until) {
    const end = points.find(p => p.tempId === event.endTimePointTempId)
    if (points.length !== 2 || end?.type !== 'event_end' || end.tempId === start.tempId || !sameQuote(end)
        || end.relatedTaskTempIds.length || end.relatedMaterialTempIds.length || end.rawText !== until) return
    // A bare end clock is local to this explicit same-day range. Compare
    // against the reported value only. Never write a computed date.
    const token = /月/u.test(until) ? until : from.replace(/\d{1,2}[:：]\d{2}$/u, '') + until
    if (!matchesClock({ ...end, rawText: token }, token)
        || start.normalizedValue.slice(0, 10) !== end.normalizedValue.slice(0, 10)
        || Date.parse(end.normalizedValue) <= Date.parse(start.normalizedValue)) return
  } else if (event.endTimePointTempId || points.length !== 1 || !/^(携带|出示|领取)$/u.test(verb)) return
  Object.assign(task, { title: verb + object, actionVerb: verb, actionObject: object,
    inferenceLevel: 'strong_inference', userConfirmationRequired: true, selected: false })
  material.selected = false
  return true
}

// Only a single instruction to the same person can connect the two actions.
// Match the whole notice so that a short citation cannot hide a different actor.
function alignDelivery(tasks, event, points, materials, evidence, source, timezone) {
  // Ignore only a pure attendance duplicate which will be removed by the
  // event filter. Do not borrow the clock of another independent task.
  const attendance = tasks.filter(t => ['参加', '出席'].includes(t.actionVerb) && t.actionObject === event.title
    && t.title === t.actionVerb + event.title && !t.materialTempIds.length && !t.completionCriteria.length
    && t.timePointTempIds.every(id => id === event.startTimePointTempId))
  const duties = tasks.filter(t => !attendance.includes(t))
  if (duties.length !== 1) return
  const [task] = duties
  if (!eventName.test(event.title) || event.inferenceLevel !== 'explicit'
      || task.inferenceLevel !== 'explicit' || task.hierarchyType !== 'task' || task.parentTempId
      || task.dependencyTempIds.length || unsafe.test(task.description) || source.length > 200) return
  if (tasks.length === 1 && citedOnsiteDuty(task, event, points, materials, evidence, source, timezone)) return
  if (event.endTimePointTempId) return
  const parts = source.trim().split(event.title)
  if (parts.length !== 2) return
  const lead = /^(?:请(?:大家|同学们)?|务必|须)?(?:于|在)?((?:\d{4}年)?\d{1,2}月\d{1,2}[日号]\s*\d{1,2}[:：]\d{2})?(参加|出席)$/u.exec(parts[0])
  const delivery = /^(?:[，,]?并(?:且)?(?:现场)?|[，,](?:请|须)?(?:于|在)?(.{5,24})前)(提交|上交|递交|报送|上传)([\p{Script=Han}A-Za-z0-9]{2,32})[。！!]?$/u.exec(parts[1])
  if (!lead || !delivery) return
  const [, deadline, verb, object] = delivery
  const action = verb + object
  const cites = (item, text) => item.evidenceIds.some(id => evidence.get(id)?.quote?.includes(text))
  const related = materials.filter(m => m.relatedTaskTempIds.includes(task.tempId) || task.materialTempIds.includes(m.tempId))
  if (!cites(event, event.title) || !cites(task, action) || /并|或|以及|然后|另行|再交|提交|上传|领取|参加|出席/u.test(object)
      || related.some(m => m.name !== object || !m.required || !cites(m, object))) return
  if (!deadline) {
    // Keep the existing task and material IDs. A simultaneous handoff has no
    // independently stated deadline. Do not manufacture or reschedule one.
    if (task.actionVerb !== lead[2] || task.actionObject !== event.title + parts[1].replace(/[。！!]$/u, '')
        || ![task.actionVerb + task.actionObject, task.actionVerb + event.title].includes(task.title)
        || !cites(task, task.actionObject) || task.timePointTempIds.some(id => id !== event.startTimePointTempId)) return
    Object.assign(task, { title: action, actionVerb: verb, actionObject: object, inferenceLevel: 'strong_inference' })
  } else {
    const start = points.find(p => p.tempId === event.startTimePointTempId)
    const due = points.find(p => p.type === 'submission_deadline')
    const owners = start?.relatedTaskTempIds.filter(id => !attendance.some(t => t.tempId === id))
    if (timezone !== 'Asia/Shanghai' || points.length !== 2 || start?.type !== 'event_start' || !due
        || task.actionVerb !== verb || task.actionObject !== object || task.title !== action
        || task.timePointTempIds.length !== 1 || task.timePointTempIds[0] !== start.tempId
        || owners.length !== 1 || owners[0] !== task.tempId
        || start.relatedMaterialTempIds.length || due.tempId === start.tempId
        || due.relatedMaterialTempIds.some(id => !task.materialTempIds.includes(id))
        || !matchesClock(start, lead[1]) || !matchesClock(due, deadline)
        || start.normalizedValue.slice(0, 4) !== due.normalizedValue.slice(0, 4)
        || Date.parse(start.normalizedValue) === Date.parse(due.normalizedValue)
        || !cites(start, lead[1]) || !cites(due, deadline + '前' + action)) return
    if (due.relatedTaskTempIds.length) {
      // A dangling raw link will be filtered later. Preserve the uncertainty
      // so normalizing again cannot silently reassign an occupied date.
      due.needsConfirmation = true
      due.selected = false
      task.selected = false
      return
    }
    start.relatedTaskTempIds = []
    task.timePointTempIds = [due.tempId]
    due.relatedTaskTempIds = [task.tempId]
    due.selected = false
  }
  task.selected = false
  for (const m of related) m.selected = false
}

// A joint assembly is a scheduled event. Keep the separate act of signing in
// when the model quoted the two halves of a single instruction separately.
function gatheringWithCheckIn(task, point, tasks, evidence, source, timezone) {
  if (task.actionVerb !== '集合' || timezone !== 'Asia/Shanghai' || !matchesClock(point, point.rawText)
      || !['task_deadline', 'event_start'].includes(point.type) || point.relatedTaskTempIds.length !== 2
      || !point.relatedTaskTempIds.includes(task.tempId) || point.relatedMaterialTempIds.length
      || point.evidenceIds.length !== 1 || point.evidenceIds[0] !== task.evidenceIds[0]) return
  const place = task.actionObject
  const at = point.rawText + '在' + place + '集合'
  const first = evidence.get(task.evidenceIds[0])
  if (!/^[\p{Script=Han}A-Za-z0-9]{1,18}$/u.test(place) || separateWork.test(place)
      || ![at, '于' + at, '在' + place + '集合'].includes(task.title) || !first?.quote.endsWith(at)
      || !/^(?:已录用[\p{Script=Han}]{0,10}志愿者|全体同学|全体成员|同学们)?(?:请|须|应|务必)?(?:于|在)?$/u.test(first.quote.slice(0, -at.length))) return
  const signer = tasks.find(t => t !== task && point.relatedTaskTempIds.includes(t.tempId))
  if (!signer || signer.inferenceLevel !== 'explicit' || signer.hierarchyType !== 'task' || signer.parentTempId
      || signer.title !== '完成签到' || signer.actionVerb !== '完成' || signer.actionObject !== '签到'
      || signer.timePointTempIds.length !== 1 || signer.timePointTempIds[0] !== point.tempId
      || signer.evidenceIds.length !== 1 || signer.dependencyTempIds.some(id => id !== task.tempId)
      || signer.materialTempIds.length || signer.completionCriteria.length) return
  const second = evidence.get(signer.evidenceIds[0])
  const before = source.slice(0, source.indexOf(first.quote))
  if ((before && !/[。；;！!\n]$/u.test(before)) || !second || !/^(?:[，,])?并(?:完成)?签到$/u.test(second.quote)
      || source.split(first.quote + second.quote).length !== 2 || source.split(point.rawText).length !== 2
      || source.split('集合').length !== 2 || source.split('签到').length !== 2
      || !/^(?:[。；;！!，,\n]|$)/u.test(source.split(first.quote + second.quote)[1])) return
  return { signer, first }
}

// Called before the normalizer filters pure attendance tasks. Its usual
// reference cleanup removes those task IDs from the retained event starts.
export function alignAttendance({ tasks, events, points, materials, evidence, source, timezone }) {
  if (unsafe.test(source)) return
  if (tasks.length && events.length === 1) alignDelivery(tasks, events[0], points, materials, evidence, source, timezone)
  const claimed = new Set([...tasks, ...events, ...points, ...materials].map(item => item.tempId))
  let serial = 1
  function addEvent(task, point, ref, title, location) {
    while (claimed.has('event-attendance-' + serial) || evidence.has('event-attendance-' + serial)) serial++
    events.push({ tempId: 'event-attendance-' + serial++, title, description: ref.quote,
      location, startTimePointTempId: point.tempId, endTimePointTempId: null,
      evidenceIds: [ref.id], confidence: Math.min(0.7, task.confidence, point.confidence, ref.confidence),
      inferenceLevel: 'strong_inference', selected: false })
  }
  for (const task of tasks) {
    if (events.length >= 30 || task.inferenceLevel !== 'explicit' || task.hierarchyType !== 'task'
        || task.parentTempId || task.dependencyTempIds.length || task.materialTempIds.length
        || task.completionCriteria.length || task.timePointTempIds.length !== 1 || task.evidenceIds.length !== 1
        || tasks.some(t => t !== task && (t.tempId === task.tempId || t.parentTempId === task.tempId))
        || materials.some(m => m.relatedTaskTempIds.includes(task.tempId))) continue
    const links = points.filter(p => p.tempId === task.timePointTempIds[0] || p.relatedTaskTempIds.includes(task.tempId))
    if (links.length !== 1) continue
    const [point] = links
    const arrival = gatheringWithCheckIn(task, point, tasks, evidence, source, timezone)
    if (arrival && point.tempId === task.timePointTempIds[0]
        && !events.some(e => e.title.includes('集合') || e.startTimePointTempId === point.tempId || e.endTimePointTempId === point.tempId)
        && !tasks.some(t => t !== task && t !== arrival.signer && (t.parentTempId === task.tempId
          || t.dependencyTempIds.includes(task.tempId) || t.timePointTempIds.includes(point.tempId)))) {
      const { signer, first } = arrival
      addEvent(task, point, first, '集合', task.actionObject)
      point.type = 'event_start'
      point.selected = false
      signer.evidenceIds.push(first.id)
      signer.dependencyTempIds = []
      signer.selected = false
      continue
    }
    if (tasks.some(t => t !== task && (t.dependencyTempIds.includes(task.tempId) || t.evidenceIds.includes(task.evidenceIds[0])
        || t.timePointTempIds.includes(task.timePointTempIds[0]) || t.actionObject.includes(task.actionObject)
        || task.actionObject.includes(t.actionObject)))) continue
    if (point.tempId !== task.timePointTempIds[0] || point.type !== 'event_start' || point.needsConfirmation
        || !point.normalizedValue || point.precision !== 'exact' || point.relatedMaterialTempIds.length
        || point.relatedTaskTempIds.length !== 1 || point.relatedTaskTempIds[0] !== task.tempId
        || point.evidenceIds.length !== 1 || point.evidenceIds[0] !== task.evidenceIds[0]
        || events.some(e => e.startTimePointTempId === point.tempId || e.endTimePointTempId === point.tempId
          || e.evidenceIds.includes(task.evidenceIds[0]) || e.title.includes(task.actionObject)
          || task.actionObject.includes(e.title))) continue
    const ref = evidence.get(task.evidenceIds[0])
    const match = attendanceClause(task, point, ref?.quote, source, timezone)
    if (!match || (match.checkIn && tasks.some(t => t !== task && /签到/u.test(t.title + t.actionObject)))) continue
    addEvent(task, point, ref, task.actionObject, match.location)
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

const disputedDuty = /取消|改期|改为|更正|延期|推迟|暂停|暂缓|暂定|待定|另行|自愿|可选|可自行|可不|可以|建议|选择|愿意|有意|如果|如需|若|或|仅限|只限|通过后|入选|报名成功|已报名|报名后|示例|举例|参考|代为|老师|主办方|工作人员|负责|禁止|不|无需|无须|勿|未|免于|[?？]/u

function citesDuty(item, phrase, evidence, source) {
  return item.evidenceIds.some(id => {
    const quote = evidence.get(id)?.quote
    return quote?.includes(phrase) && source.includes(quote)
  })
}

// "参加培训，请携带学生证" describes one occasion, not a task that must
// finish before the card can be brought. Only resolve a literal event ID
// backed by the same start, the same unique adjacent action and the object.
function alignCarry({ tasks, events, points, materials, evidence, source }) {
  if (events.length !== 1) return
  const [event] = events
  const start = points.find(p => p.tempId === event.startTimePointTempId)
  if (!event.selected || event.inferenceLevel !== 'explicit' || !start?.selected
      || start.type !== 'event_start' || !start.normalizedValue || start.needsConfirmation
      || !['exact', 'date_only'].includes(start.precision) || !start.rawText
      || !citesDuty(start, start.rawText, evidence, source)
      || [...tasks, ...materials, ...points].some(row => row.tempId === event.tempId)) return
  const anchor = ['参加', '出席'].map(verb => verb + event.title.replace(/^(参加|出席)/u, ''))
    .find(text => source.split(text).length === 2 && citesDuty(event, text, evidence, source))
  if (!anchor) return
  const [before, after] = source.split(anchor)
  if (!before.split(/[。；;！\n]/u).at(-1).includes(start.rawText)) return
  const match = /^(?:[，,。](?:并|同时)?|并)(?:请|须|需|务必){0,2}(携带|出示|带上|自带)([\p{Script=Han}A-Za-z0-9]{2,24})(?=[。；;！\n]|$)/u.exec(after)
  if (!match) return
  const [, verb, object] = match
  const phrase = verb + object
  if (source.split(phrase).length !== 2 || /并|后再|然后|以及|由|时再/u.test(object)) return
  const owners = tasks.filter(t => t.actionObject === object && t.actionVerb === verb)
  const items = materials.filter(m => m.name === object)
  if (owners.length !== 1 || items.length !== 1) return
  const [task] = owners
  const [material] = items
  if (task.selected && task.inferenceLevel === 'explicit' && task.parentTempId === null
      && task.dependencyTempIds.length === 1 && task.dependencyTempIds[0] === event.tempId
      && task.timePointTempIds.length === 1 && task.timePointTempIds[0] === start.tempId
      && start.relatedTaskTempIds.includes(task.tempId)
      && task.materialTempIds.length === 1 && task.materialTempIds[0] === material.tempId
      && material.required && material.selected && material.relatedTaskTempIds.includes(task.tempId)
      && citesDuty(task, phrase, evidence, source) && citesDuty(material, object, evidence, source)) {
    task.dependencyTempIds = []
  }
}

// A combined model row can conceal a second explicit action. Keep the
// quoted verbs, split material ownership and preserve the one shared due
// date. A list of items to submit together is still one task.
function separateCitedActions({ tasks, standalone, events, points, materials, evidence, source }) {
  if (events.length || tasks.length >= 20 || standalone.length >= 20) return
  for (const task of [...standalone]) {
    if (tasks.length >= 20 || task.parentTempId || task.hierarchyType !== 'task'
        || task.inferenceLevel !== 'explicit' || !task.selected || task.completionCriteria.length
        || ![1, 2].includes(task.materialTempIds.length) || task.timePointTempIds.length > 1 || task.dependencyTempIds.length
        || tasks.some(t => t.parentTempId === task.tempId || t.dependencyTempIds.includes(task.tempId))) continue
    const linked = materials.filter(m => task.materialTempIds.includes(m.tempId) || m.relatedTaskTempIds.includes(task.tempId))
    if (linked.length !== task.materialTempIds.length || linked.some(m => !m.required || !m.selected || !task.materialTempIds.includes(m.tempId)
        || m.relatedTaskTempIds.length !== 1 || m.relatedTaskTempIds[0] !== task.tempId)) continue
    // A required document may have been extracted with its own instruction
    // but no owner. Only a unique, literal adjacent verb can claim it.
    const orphan = linked.length === 1
    if (orphan) {
      const free = materials.filter(m => !m.relatedTaskTempIds.length && m.required && m.selected
        && m.name !== linked[0].name && !tasks.some(t => t.materialTempIds.includes(m.tempId)))
      if (free.length !== 1 || task.actionObject !== linked[0].name
          || source.indexOf(free[0].name) <= source.indexOf(linked[0].name)) continue
      linked.push(free[0])
    }
    if (linked.some(m => !/^[\p{Script=Han}A-Za-z0-9]{2,32}$/u.test(m.name)
        || !citesDuty(m, m.name, evidence, source))) continue
    const [left, right] = [...linked].sort((a, b) => source.indexOf(a.name) - source.indexOf(b.name))
    if (left.tempId === right.tempId || linked.some(m => source.split(m.name).length !== 2
        || tasks.some(t => t !== task && (t.title.includes(m.name) || t.materialTempIds.includes(m.tempId))))) continue
    const first = task.actionVerb
    if (!/^(填写|填报|签署|签字|打印|下载|撰写|准备|制作|上传|提交)$/u.test(first)) continue
    const head = first + left.name
    const index = source.indexOf(head)
    if (index < 0 || !task.actionObject.includes(left.name) || (!orphan && !task.actionObject.includes(right.name))) continue
    const end = source.indexOf(right.name) + right.name.length
    const middle = source.slice(index + head.length, end - right.name.length)
    const second = /^(?:[，,]?(?:并且|并|同时|并同时)|、)(上传|提交|签署|填写|打印|发送|递交|上交|携带|出示)$/u.exec(middle)?.[1]
    if (!second || second === first || !/^(?:[。；;！\n]|$)/u.test(source.slice(end))) continue
    if (orphan) {
      if (!citesDuty(task, head, evidence, source) || !citesDuty(right, second + right.name, evidence, source)) continue
    } else if (!citesDuty(task, source.slice(index, end), evidence, source)) continue
    const lead = source.slice(0, index).split(/[。；;！\n]/u).at(-1)
    const links = points.filter(p => p.relatedTaskTempIds.includes(task.tempId))
    const [due] = links
    if (orphan && points.some(p => p !== due && p.relatedMaterialTempIds.includes(right.tempId))) continue
    if (links.length !== task.timePointTempIds.length || (due && (due.tempId !== task.timePointTempIds[0]
        || !due.selected || due.needsConfirmation || due.relatedTaskTempIds.length !== 1
        || !['submission_deadline', 'task_deadline'].includes(due.type) || !due.normalizedValue
        || !due.rawText || !citesDuty(due, due.rawText, evidence, source)
        || !lead.includes(due.rawText) || !lead.endsWith('前')))) continue
    const prefix = due ? lead.slice(0, lead.indexOf(due.rawText)) : lead
    if (!/^(?:请|同学们请|各位同学请|学生须|请大家|请同学们|须|务必)?(?:于|在)?$/u.test(prefix)
        || (due && ![due.rawText, due.rawText + '前'].includes(lead.slice(prefix.length)))) continue
    const tempId = 'duty-' + task.tempId.slice(0, 90)
    if ([...tasks, ...points, ...materials].some(t => t.tempId === tempId) || evidence.has(tempId)) continue
    const extra = { ...task, tempId, title: second + right.name, actionVerb: second, actionObject: right.name,
      dependencyTempIds: [], completionCriteria: [],
      timePointTempIds: [...task.timePointTempIds], evidenceIds: [...(orphan ? right : task).evidenceIds],
      materialTempIds: [right.tempId], estimatedMinutes: null }
    if (orphan) {
      extra.description = extra.title
      extra.confidence = Math.min(task.confidence, right.confidence)
    }
    Object.assign(task, { title: head, actionObject: left.name, materialTempIds: [left.tempId], estimatedMinutes: null })
    right.relatedTaskTempIds = [tempId]
    if (due) due.relatedTaskTempIds.push(tempId)
    standalone.splice(standalone.indexOf(task) + 1, 0, extra)
    tasks.push(extra)
  }
}

export function alignCompoundDuties(context) {
  if (disputedDuty.test(context.source)) return
  alignCarry(context)
  separateCitedActions(context)
}
