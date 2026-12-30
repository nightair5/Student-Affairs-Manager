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
