// Recover a literal excerpt only when the quoted change, raw value and ISO
// value all agree. Never derive an old/new ordering from calendar order.
const dateToken = /(?<!\d)(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号](?:\s*(\d{1,2})[:：](\d{2})(?![\d:：]))?/gu
const changed = /改为|改到|改至|更正为|调整至|延至|提前至|推迟到|现在是/gu

function sameDate(match, iso) {
  const parts = typeof iso === 'string' && iso.match(/^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d):00(?:\.000)?(?:Z|[+-]\d\d:\d\d))?$/u)
  return parts && (!match[1] || match[1] === parts[1]) && Number(match[2]) === Number(parts[2])
    && Number(match[3]) === Number(parts[3]) && Boolean(match[4]) === Boolean(parts[4])
    && (!match[4] || (Number(match[4]) === Number(parts[4]) && match[5] === parts[5]))
}

// Check adjacent language too. A short quote might omit a negation, a
// question mark or an explicit clarification from the same sentence.
function surrounding(source, quote) {
  const at = source.indexOf(quote)
  const left = source.slice(0, at).split(/[。；;！\n]/u).at(-1)
  const right = source.slice(at + quote.length).split(/[。；;！\n]/u)[0]
  return { left, right }
}

function recoverOriginal(pair, ref, source) {
  const line = ref.quote
  if (!line || line.length > 200 || source.split(line).length !== 2) return
  const { left, right } = surrounding(source, line)
  if (/[？?]|暂不|并非|没有|未改|不改|不调整|是否|考虑|提议|如果|假设|例如|拟将|可能|暂定/u.test(left + line + right)) return
  const markers = [...line.matchAll(changed)]
  const dates = [...line.matchAll(dateToken)]
  if (markers.length !== 1 || dates.length !== 2) return
  const [before, after] = dates
  const between = line.slice(before.index + before[0].length, after.index)
  const prefix = /(?:原(?:来|定|截止(?:日期|时间)?|收件日)?(?:为|是|于)?|从|由)$/u
  if (between.trim() !== markers[0][0] || !prefix.test(line.slice(0, before.index))) return
  const old = pair.find(p => sameDate(before, p.normalizedValue))
  const next = pair.find(p => sameDate(after, p.normalizedValue))
  if (!old || !next || old === next || !old.evidenceIds.includes(ref.id)
      || !next.evidenceIds.includes(ref.id) || !next.rawText.includes(after[0]) || !line.includes(next.rawText)
      || line.includes(old.rawText)) return
  const raw = [...old.rawText.matchAll(dateToken)]
  if (raw.length !== 1 || !sameDate(raw[0], old.normalizedValue)) return
  const context = old.rawText.replace(dateToken, '')
  if (!/^(?:原|旧|原来|原定|[（(](?:原|旧)(?:截止|时间|期限)?[）)])$/u.test(context)) return
  old.rawText = before[0]
  old.needsConfirmation = true
  old.selected = false
}

// An event's start cannot prove when it ended. Do not silently schedule an
// assignment using the start as an anchor for "the day after completion".
const afterFinish = /(?:(?:讲座|活动|课程|培训|考试|会议|比赛|报告会|演出|实习)?结束|听完|散场|下课|结课)后(?:的)?(?:次日|第二天|翌日)(?:清晨|早上|上午|中午|下午|晚上|傍晚)?(?:\d{1,2}(?:[:：]\d\d|点半?))?前/gu

function guardRelative(point, refs, ambiguities, source) {
  if (!point.type.endsWith('_deadline') || !point.rawText) return
  const matches = refs.flatMap(ref => [...ref.quote.matchAll(afterFinish)].map(m => ({ ref, phrase: m[0] })))
  if (matches.length !== 1) return
  const { ref, phrase } = matches[0]
  if (!/(?:次日|第二天|翌日)/u.test(point.rawText) || !phrase.includes(point.rawText)
      || source.split(ref.quote).length !== 2) return
  const { left, right } = surrounding(source, ref.quote)
  if (/改为|取消|不再|并非|无需|不必|即为|也就是|[？?]/u.test(left + ref.quote + right)
      || /\d{1,2}月\d{1,2}[日号]/u.test(ref.quote + right)) return
  Object.assign(point, { rawText: phrase, normalizedValue: null, precision: 'relative',
    needsConfirmation: true, isAllDay: false, selected: false })
  const id = 'relative-' + point.tempId.slice(0, 80)
  if (ambiguities.length >= 30 || ambiguities.some(a => a.id === id
      || (a.evidenceIds.includes(ref.id) && /截止|期限|时限/u.test(a.field)))) return
  ambiguities.push({ id, field: '相对截止时间', message: '请核对实际结束日期，再确认“' + phrase + '”对应的截止时间。',
    options: [], evidenceIds: [ref.id] })
}

// A day number is not evidence for the current month. Limit inheritance to
// a single, short, quoted agenda with no competing dates or relative anchors.
const clock = /(?<!\d)([01]?\d|2[0-3])[:：]([0-5]\d)(?![\d:：])/gu
const sameDay = /(?:同日|当日)\s*([01]?\d|2[0-3])[:：]([0-5]\d)(?![\d:：])/gu
const otherAnchor = /昨天|今天|明天|后天|次日|隔日|翌日|月底|星期|周[一二三四五六日天]|[上下本]周|(?:\d+|[一二三四五六七八九十]+)天[后前内]|\d[./-]\d|跨日|凌晨|午夜|前一晚/u

function cited(point, evidence, line, pattern) {
  return point.evidenceIds.map(id => evidence.get(id)).find(e =>
    e?.quote && line.split(e.quote).length === 2 && e.quote.includes(pattern))
}

function askDate(point, refs, ambiguities, message, missingMonth) {
  const related = ambiguities.filter(a => a.evidenceIds.includes(refs[0])
    && /日期|月份|截止|时限|时间/u.test(a.field) && (missingMonth ? /月份|未写月|未给出月/u : /当日|同日/u).test(a.message))
  // A proposed calendar date can be the model's reference date, even when it
  // correctly reports an unknown month. Never leave it as a shortcut to save.
  for (const question of related) {
    if (question.options) question.options = question.options.filter(option =>
      !/\d{4}[-/.年]\d{1,2}|\d{1,2}月|^\d{1,2}[-/.]\d{1,2}(?:日|号|$)/u.test(option))
  }
  // A question covering multiple clocks is not owned by any single one.
  const prior = related.find(a => a.message === message && a.evidenceIds.every(ref => refs.includes(ref)))
    || related.find(a => a.evidenceIds.length === 1 && !a.message.startsWith('原文只写了“'))
  const id = 'schedule-' + point.tempId.slice(0, 80)
  if (prior) {
    prior.message = message
    prior.evidenceIds = [...new Set([...prior.evidenceIds, ...refs])]
  } else if (ambiguities.length < 30 && !ambiguities.some(a => a.id === id)) {
    ambiguities.push({ id, field: '日程日期', message, evidenceIds: refs, options: [] })
  }
  point.evidenceIds = [...new Set([...point.evidenceIds, ...refs])]
  point.needsConfirmation = true
  point.selected = false
}

function missingMonth(points, evidence, line, ambiguities) {
  if (/[年月]|[一二三四五六七八九十]+[日号]/u.test(line)) return
  const days = [...line.matchAll(/(?<![\d第])([12]\d|3[01]|0?[1-9])[日号](?!楼|馆|教室|车|线|房|门|室|厅|桌|座|组|队|选手|码|窗口|设备|院|站|航|台|店|地铁|柜|宿舍|公寓|场地|内|后|历)/gu)]
  if (days.length !== 1) return
  const day = days[0]
  const heading = points.map(p => cited(p, evidence, line, day[0])).find(Boolean)
  if (!heading) return
  for (const point of points) {
    const own = cited(point, evidence, line, day[0])
    const clocks = [...point.rawText.matchAll(clock)]
    const local = clocks.length === 1 && cited(point, evidence, line, clocks[0][0])
    if (!own && (!local || line.indexOf(local.quote) < day.index)) continue
    if (!point.rawText.includes(day[0]) && !local) continue
    // A guessed day inconsistent with the heading is not a second date.
    // Keep the literal heading and clock instead of letting that guess stand.
    const refs = local && local.id !== heading.id ? [local.id, heading.id] : [heading.id]
    Object.assign(point, { normalizedValue: null, precision: 'vague', isAllDay: false })
    askDate(point, refs, ambiguities, '原文只写了“' + day[0] + '”，请核对“' + point.rawText + '”对应的月份。', true)
  }
}

function alignAgenda(points, evidence, line, ambiguities, timezone) {
  if (timezone !== 'Asia/Shanghai' || /时区|当地时间|夏令时|UTC|GMT|美东|东京时间|纽约时间|[?？]|可能|预计|暂定|约|或者|改为|更正|延至|取消|另行|另有|另外|另一|其他|分别为|不在|不再|并非|不是|不同日|非同日|非当日|如果|无需|不必|待定/iu.test(line)) return
  const dates = [...line.matchAll(dateToken)]
  // For a list of independently dated deadlines, do not match by calendar
  // order. A literal year, date and clock in a unique citation can correct a
  // swapped ISO value without inferring any missing component.
  if (dates.length > 1 && !/左右|前后|改期|变更|推迟|至|[~～—-]|原定|延期|或|跨天|到\d|另定/u.test(line)) {
    for (const p of points) {
      if (!p.type.endsWith('_deadline') || !p.selected || p.needsConfirmation || p.precision !== 'exact'
          || p.timezone !== timezone || typeof p.normalizedValue !== 'string' || !p.normalizedValue.endsWith('+08:00')) continue
      const date = dates.find(d => d[1] && d[4] && (d[0] === p.rawText || d[0] + '前' === p.rawText))
      if (!date || line.split(date[0]).length !== 2 || !/^20\d\d$/u.test(date[1])
          || Number(date[4]) > 23 || Number(date[5]) > 59) continue
      const ref = cited(p, evidence, line, p.rawText)
      if (!ref || [...ref.quote.matchAll(dateToken)].length !== 1) continue
      const day = date[1] + '-' + date[2].padStart(2, '0') + '-' + date[3].padStart(2, '0')
      if (Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day) {
        p.normalizedValue = day + 'T' + date[4].padStart(2, '0') + ':' + date[5] + ':00+08:00'
      }
    }
  }
  if (dates.length !== 1 || !dates[0][4] || (line.match(/\d+[日号月]/gu) || []).length !== 2) return
  const date = dates[0]
  const anchors = points.filter(p => p.type.endsWith('_deadline') && p.timezone === timezone && !p.needsConfirmation
    && p.precision === 'exact' && p.rawText.includes(date[0]) && sameDate(date, p.normalizedValue)
    && p.normalizedValue.endsWith('+08:00') && cited(p, evidence, line, date[0]))
  if (anchors.length !== 1) return
  const anchor = anchors[0]
  const day = anchor.normalizedValue.slice(0, 10)
  if (!Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day || !/^20\d\d-/u.test(day)) return
  const dateRef = cited(anchor, evidence, line, date[0])
  for (const point of points) {
    // A non-null model guess is not proof of a date. Use the same evidence
    // checks as for an empty value, without converting other time zones.
    if (!point.type.endsWith('_deadline') || point.timezone !== timezone
        || (point.normalizedValue !== null && !String(point.normalizedValue).endsWith('+08:00'))) continue
    const matches = [...point.rawText.matchAll(sameDay)]
    if (matches.length !== 1) continue
    const [phrase, hour, minute] = matches[0]
    const ref = cited(point, evidence, line, phrase)
    if (!ref || line.split(phrase).length !== 2
        || [...ref.quote.matchAll(clock)].length !== 1 || /左右|前后|大概|大约|推迟|待定|至|到[0-9]|[~～—-]/u.test(ref.quote)) continue
    const value = day + 'T' + hour.padStart(2, '0') + ':' + minute + ':00+08:00'
    if (line.indexOf(phrase) > date.index) {
      // A following “同日” points back to the one dated entry. Do not
      // promote an unchecked item or confuse a shift into the next day.
      if (!anchor.selected || /次晚|隔天|前日|第二日|次晨|翌晨|当晚|上午|下午|早上|晚上|中午|夜里|之前一天|延后|推迟|跨天|北京时间以外/u.test(line)
          || /[一二三四五六七八九十]+[月日号]/u.test(line)
          || !/^(?:同日|当日)\s*\d{1,2}[:：]\d\d前?$/u.test(point.rawText)
          || !line.includes(point.rawText) || !ref.quote.includes(point.rawText)) continue
      const ids = [...new Set([...point.evidenceIds, dateRef.id])]
      if (ids.length > 20) continue
      Object.assign(point, { normalizedValue: value, precision: 'exact', isAllDay: false, evidenceIds: ids })
      continue
    }
    Object.assign(point, { normalizedValue: value, precision: 'exact', isAllDay: false })
    askDate(point, [ref.id, dateRef.id], ambiguities, '请核对“' + phrase + '”是否与后文“' + date[0] + '”在同一天。', false)
  }
}

// “Before the next session starts” can qualify a personal action without
// scheduling that session. Require both directions of the link and the exact
// instruction in a shared citation. A separately scheduled event wins.
function beforeNextSession(point, tasks, evidence, source, ambiguities) {
  if (point.type !== 'event_start' || point.normalizedValue !== null || point.relatedTaskTempIds.length !== 1
      || !/^下一?次[\p{Script=Han}]{0,12}(?:课|会议|例会|组会|培训|研讨会|讲座|活动|排练|考试)开始之?前$/u.test(point.rawText)
      || source.split(point.rawText).length !== 2) return
  const owners = tasks.filter(t => t.timePointTempIds.includes(point.tempId))
  if (owners.length !== 1) return
  const [task] = owners
  if (task.tempId !== point.relatedTaskTempIds[0] || task.timePointTempIds.length !== 1
      || task.inferenceLevel !== 'explicit' || !task.actionObject
      || !/^(?:看完|读完|阅读|预习|复习|核对|检查|准备|整理|打印|下载|完成)$/u.test(task.actionVerb)) return
  const refs = point.evidenceIds.filter(id => task.evidenceIds.includes(id)).map(id => evidence.get(id))
    .filter(ref => ref?.quote.includes(point.rawText) && source.includes(ref.quote))
  if (refs.length !== 1) return
  const [ref] = refs
  const line = source.split(/[。；;！!\n]/u).find(s => s.includes(point.rawText))
  if (!line || line.length > 180 || /[?？]|不必|不用|不要|不需|无须|无需|不再|并非|不要求|未要求|请勿|禁止|取消|是否|如果|改为|可能|自愿|可选/u.test(line)
      || /提交|上交|上传|报名|注册|参加|签到|提前|推迟|延期|另行|[年月日号点时分]前/u.test(line)
      || otherAnchor.test(line) || /\d{1,2}[月日号点时:：]/u.test(line)) return
  const clause = ref.quote.split(/[，,。；;！!\n]/u).find(s => s.includes(point.rawText))
  if (!clause) return
  const [before, after] = clause.split(point.rawText)
  if (!after.startsWith(task.actionVerb)
      || (!before.includes(task.actionObject) && !after.slice(task.actionVerb.length).includes(task.actionObject))) return
  const prior = ambiguities.find(a => a.evidenceIds.length === 1 && a.evidenceIds[0] === ref.id
    && /^(?:.*开始时间|.*截止时间|日期|时间)$/u.test(a.field) && a.message.includes(point.rawText))
  const id = 'before-' + point.tempId.slice(0, 80)
  if (!prior && (ambiguities.length >= 30 || ambiguities.some(a => a.id === id))) return
  Object.assign(point, { type: 'task_deadline', precision: 'relative', isAllDay: false,
    normalizedValue: null, needsConfirmation: true, selected: false })
  if (prior) prior.field = '任务截止时间'
  else ambiguities.push({ id, field: '任务截止时间', message: '请核对“' + point.rawText + '”对应的截止时间。',
    options: [], evidenceIds: [ref.id] })
}

// A venue still to be announced is not a second meeting. “Prepare now”
// gives an action, not a personal deadline. Remove only isolated non-dates
// with an exact, unambiguous quote and no other owner. Keep the source.
function discardNonDates(points, tasks, events, evidence, source, ambiguities) {
  for (const point of [...points]) {
    if (point.precision !== 'vague' || point.normalizedValue !== null || !point.needsConfirmation
        || point.selected || point.evidenceIds.length !== 1 || !point.rawText
        || events.some(e => e.startTimePointTempId === point.tempId || e.endTimePointTempId === point.tempId)) continue
    const [id] = point.evidenceIds
    const quote = evidence.get(id)?.quote
    if (!quote?.includes(point.rawText) || source.split(quote).length !== 2) continue
    const { left, right } = surrounding(source, quote)
    if (/[?？]|改为|延期|取消|无需|假如|如果|暂不|并非|未定时间/u.test(left + quote + right)) continue
    const owners = tasks.filter(t => t.timePointTempIds.includes(point.tempId) || point.relatedTaskTempIds.includes(t.tempId))
    if (point.type === 'event_start' && !owners.length && !point.relatedTaskTempIds.length
        && !point.relatedMaterialTempIds.length && /^(?:具体|活动|会议)?(?:教室|地点|会场|场地)(?:另行通知|待通知|另行公布|待定)$/u.test(quote)
        && (!left.trim() || /[，,]$/u.test(left.trim())) && !right.trim()
        && ambiguities.some(a => a.evidenceIds.includes(id) && /地点|场地|教室|会场/u.test(a.field) && !/时间|日期/u.test(a.field))) {
      points.splice(points.indexOf(point), 1)
      continue
    }
    if (point.type !== 'task_deadline' || owners.length !== 1 || point.relatedTaskTempIds.length !== 1
        || !/^(?:请|大家|请大家)?现在先(?:把|将)?[^，。！？；\s]{1,30}(?:准备好|整理好|备好)$/u.test(quote)
        || !point.rawText.includes('现在') || /[年月日号点时分周天前后\d]|期限|截止|之内|以前|务必|必须/u.test(left + quote + right)) continue
    const [task] = owners
    if (task.tempId !== point.relatedTaskTempIds[0] || task.timePointTempIds.length !== 1
        || task.inferenceLevel !== 'explicit' || !task.actionObject || !quote.includes(task.actionObject)
        || !task.evidenceIds.includes(id) || !/^(?:准备|整理|备好)$/u.test(task.actionVerb)
        || point.relatedMaterialTempIds.some(m => !task.materialTempIds.includes(m))) continue
    points.splice(points.indexOf(point), 1)
    task.timePointTempIds = []
    for (const note of [...ambiguities]) {
      if (note.evidenceIds.length === 1 && note.evidenceIds[0] === id && /^(?:准备|整理|任务)?截止时间$/u.test(note.field)
          && note.message.includes(quote) && /未给出|未写明|没有明确/u.test(note.message)) {
        ambiguities.splice(ambiguities.indexOf(note), 1)
      }
    }
  }
}

export function guardQuotedTime({ points, conflicts, ambiguities, evidence, source, timezone, tasks, events }) {
  if (!conflicts.length && tasks && events) discardNonDates(points, tasks, events, evidence, source, ambiguities)
  if (events?.length === 0 && tasks?.length && points.length === 1 && !conflicts.length) {
    beforeNextSession(points[0], tasks, evidence, source, ambiguities)
  }
  const line = source.trim()
  if (line && line.length <= 250 && !conflicts.length && !/[。！!\n]/u.test(line.replace(/[。！!]+$/u, '')) && !otherAnchor.test(line)) {
    if (/\d月/u.test(line)) alignAgenda(points, evidence, line, ambiguities, timezone)
    else missingMonth(points, evidence, line, ambiguities)
  }
  for (const conflict of conflicts) {
    const pair = points.filter(p => p.type.endsWith('_deadline') && conflict.entityTempIds.includes(p.tempId))
    if (pair.length !== 2 || conflict.evidenceIds.length !== 1
        || !pair[0].relatedTaskTempIds.some(id => pair[1].relatedTaskTempIds.includes(id))) continue
    const ref = evidence.get(conflict.evidenceIds[0])
    if (ref) recoverOriginal(pair, ref, source)
  }
  if (points.filter(p => p.type === 'event_start').length !== 1
      || points.some(p => p.type === 'event_end' && p.normalizedValue)) return
  for (const point of points) {
    const refs = point.evidenceIds.map(id => evidence.get(id)).filter(e => e?.quote)
    guardRelative(point, refs, ambiguities, source)
  }
}
