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

export function guardQuotedTime({ points, conflicts, ambiguities, evidence, source }) {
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
