import { attendanceLead, optionalCarry } from './attendanceScope'
import { noticeActor } from './noticeActor'
import { conditionPattern, isBackground, readAction, type LocalAction } from './localActions'

interface Clause {
  start: number
  end: number
  text: string
  breakBefore: string
}

const handoff = /^(?:出示|携带|带(?:上|来)?|交(?:回)?|提交|上交|递交|补交|上传|填写|打印)$/u
const material = /(?:表|单|卡|证|证明|报告|照片|文件|文档|作业|材料|记录|协议|问卷|作品|海报|视频|说明|书|稿|函|件|图)$/u
const ending = /(?:就行了?|即可)$/u
const companion = /(?:集合|例会|会议|班会|培训|讲座|答辩|开会)((?:后|时)?(?:请|需|须|应|要|务必)|后|时)((?:完成)?签到|(?:汇报|说明|报告|说一下).{1,20}(?:进度|进展|结果|情况))$/u

export const choiceSuffix = /[（(]?(?:二选一|三选一|任选其一|任选一项|任选一种)[）)]?$/u
const carryDirective = /(?:开(?:个|一[场个次])?(?:小)?会|班会|例会|会议)(\s*(?:时\s*)?(?:请(?:务必)?|需(?:要)?|须|应|要|务必|记得|可以?(?:自行|自)?)\s*|\s*时\s*)((?:携带|带).{1,60})$/u

/** A list governed by 带 can contain stationery in addition to documents.
 * Never promote bare stationery names elsewhere to deliverables. */
export function carriedItems(action: LocalAction) {
  if (!/^(?:携带|带(?:上|来)?)$/u.test(action.verb)) return false
  const list = action.object.replace(choiceSuffix, '')
  if (list.includes('或') && /[、和及与]/u.test(list)) return false
  return list.split(/或者?|[、和及与]/u).map(name => name.trim()).every(name =>
    !/^(?:的|队)|截止|最晚|上传|提交/u.test(name)
    && (material.test(name) || /(?:笔记本|电脑|记录本|签字笔|中性笔|纸笔)$/u.test(name)))
}

const reminderPrefix = /^(?:请)?(?:别忘(?:了|记)?|记得)\s*(.{2,48})$/u
const meeting = /例会|会议|班会|开会|座谈会|研讨会|交流会|说明会|答辩|培训/u

function reminderKind(text: string) {
  const body = text.match(reminderPrefix)?.[1]
  if (!body) return
  if (isBackground(body) || /目录|仅供|可选|可(?:以)?自带|自愿提交|非必需|非必须|不强制|可能要/u.test(body)) return 'ignore'
  if (!material.test(body) || /[：:、？?]|另一|其他活动|下次|下场|截止|如|若/u.test(body)) return
  // A noun like 签到表 is not a request to check in. Keep a real verb
  // governing the document ("带签到表", "准备汇报稿") on the normal task path.
  if (!readAction(body, false) || /^(?:(?:上|本|这|近)(?:月|周|次|季度)的?)?(?:签到表|汇报稿|(?:签到|签字|缴费)记录)$/u.test(body)) {
    if (meeting.test(body) && /明天|后天|下周|下月|后续|另一次|别的|其他|\d+[月日号点]/u.test(body)) return 'ignore'
    return 'note'
  }
}

export function meetingMaterialReminder(source: string, eventQuote: string, events: readonly { description: string }[] = []) {
  if (!meeting.test(eventQuote) || eventQuote.split(/[、和与及或]/u).filter(part => meeting.test(part)).length > 1) return
  const start = source.indexOf(eventQuote)
  if (start < 0 || start !== source.lastIndexOf(eventQuote)) return
  // A note following a list of events could apply to several of them. A new
  // sentence with its own single event is independent.
  const before = source.slice(0, start).split(/[。！!？?\r\n]/u).at(-1) ?? ''
  if (events.some(other => other.description && before.includes(other.description))) return
  const suffix = source.slice(start + eventQuote.length)
  const match = suffix.match(/^[ \t]*[，,；;]([^，,；;。！!？?\r\n]+)([？?]|[，,；;]([^，,；;。！!？?\r\n]+))?/u)
  const note = match?.[1].trim()
  if (!note || reminderKind(note) !== 'note' || /^[？?]/u.test(match?.[2] ?? '')) return
  if (/不用|不必|无需|无须|不需要|可选|仅供|仅作|非必需|非必须|自愿|不强制|可以?不带/u.test(match?.[3] ?? '')) return
  return note
}

function handoffAction(text: string) {
  const action = readAction(text.trim().replace(ending, ''), false)
  return action?.kind === 'task' && handoff.test(action.verb) && material.test(action.object) ? action : null
}

/** Split only an independently expressed verb and object. Keep the text and
 * source positions of every piece intact, including intervening list items. */
export function linkedClauses<T extends Clause>(pieces: T[], timedBody: (value: string) => string | undefined, source: string) {
  const result: Array<T & { linked?: boolean; meetingCarry?: boolean; contextStart?: number }> = []
  for (let i = 0; i < pieces.length; i++) {
    let piece: T & { contextStart?: number; meetingCarry?: boolean } = pieces[i]
    const next = pieces[i + 1]
    const previous = pieces[i - 1]
    if (previous && /^[，,；;]$/u.test(piece.breakBefore) && meeting.test(previous.text)
      && reminderKind(piece.text.trim()) && !isBackground(previous.text)
      && readAction(previous.text, timedBody(previous.text) !== undefined)?.kind === 'event') continue
    if (/^(?:申请|办理).{1,22}时$/u.test(piece.text.trim()) && !isBackground(piece.text)
      && next && /^[，,]\s*$/u.test(next.breakBefore) && /^(?:请|应|需|须)?(?:出示|携带|提交|递交)/u.test(next.text.trim())
      && handoffAction(next.text)) {
      piece = { ...next, contextStart: piece.start, breakBefore: piece.breakBefore }
      i++
    }
    if (isBackground(piece.text)) { result.push(piece); continue }
    const paired = previous && /^[，,；;]$/u.test(piece.breakBefore) && meeting.test(previous.text)
    const detail = /(?:开会|班会|例会|会议)时(.{0,16}带.+)$/u.exec(piece.text)?.[1] ?? (paired ? piece.text.trim() : '')
    if (detail.includes('带') && (/[？?]/u.test(source[piece.end]) || /(?:吗|么|呢)$/u.test(detail)
      || /(?:不能|不可(?:以)?|不准|不允许|可以?不)(?:携带|自带|带)/u.test(detail)
      || noticeActor(detail).role === 'staff')) continue
    // A dependent instruction cannot survive without its staff-only or
    // cancelled meeting. A new dated clause has its own scope.
    // A conditional meeting is the subject of the request, not an
    // independent event. Let attendanceClauses own the entire phrase.
    if (piece.text.includes('带') && attendanceLead(piece.text.trim())) { result.push(piece); continue }
    if (paired && !attendanceLead(previous.text.trim()) && /(?:开会|会议|例会|班会)$/u.test(previous.text.trim())
      && /^(?:请|需(?:要)?|须|应|要|务必|可以?自?)?(?:携带|带)/u.test(detail)
      && timedBody(previous.text) !== undefined && timedBody(detail) === undefined) {
      piece = { ...piece, meetingCarry: true }
    }
    const carry = carryDirective.exec(piece.text.trimEnd())
    const directive = carry ?? companion.exec(piece.text.trimEnd())
    if (directive) {
      const end = piece.text.trimEnd().length - directive[1].length - directive[2].length
      const event = piece.text.slice(0, end)
      const body = timedBody(event)
      // A reference to a past meeting, a question or a document label
      // does not independently direct the student to attend or bring anything.
      if (carry && /^(?:上次|前次|上回|上一次)(?:会议|例会|班会)$/u.test(body ?? event.trim())) continue
      if (body !== undefined && (carry ? readLinkedAction(body, true, false, false) : readAction(event, true))?.kind === 'event') {
        if (carry) {
          if (/[？?]/u.test(source[piece.end]) || /(?:吗|么|呢)$/u.test(carry[2]) || /^(?:携带|带)的/u.test(carry[2])) continue
          const action = readAction(carry[2].replace(ending, ''), false)
          if (!action || !carriedItems(action)) {
            if (!optionalCarry(carry[1] + carry[2])) { result.push(piece); continue }
            // Unfamiliar equipment may remain a suggestion. Do not treat
            // 带来启发 or 带队 as a direction to bring a physical item.
            if (!action || !/^(?:带|带上|携带)$/u.test(action.verb)
              || /^(?:队|领)|或|截止|最晚|上传|提交/u.test(action.object)) continue
          }
        }
        result.push({ ...piece, end: piece.start + end, text: event })
        result.push({ ...piece, start: piece.start + end + directive[1].length, text: directive[2], breakBefore: directive[1], linked: true, meetingCarry: !!carry })
        continue
      }
    }
    const parts = piece.text.split('、')
    if (parts.length === 1 || !handoffAction(parts[0]) || /(?:或者?|任选|二选一|不必|不用|只需其一)/u.test(piece.text)) {
      result.push(piece)
      continue
    }
    let cursor = 0
    let offset = parts[0].length
    for (const part of parts.slice(1)) {
      const action = handoffAction(part)
      if (action && part.trimStart().startsWith(action.verb) && !/^交(?:接|通|换|互|流|易|付|叉)/u.test(part.trimStart())) {
        result.push({ ...piece, start: piece.start + cursor, end: piece.start + offset,
          text: piece.text.slice(cursor, offset), linked: cursor !== 0, breakBefore: cursor ? '、' : piece.breakBefore })
        cursor = offset + 1
      }
      offset += part.length + 1
    }
    result.push(cursor ? { ...piece, start: piece.start + cursor, text: piece.text.slice(cursor), linked: true, breakBefore: '、' } : piece)
  }
  return result
}

export function readLinkedAction(text: string, timed: boolean, afterEvent: boolean, linked: boolean): LocalAction | null {
  if (timed && conditionPattern.test(text)) {
    const body = text.replace(/^.{1,24}?(?:同学|学生|人员|志愿者|团队|队伍)(?:看这里[：:]|[应须需请要]于?)/u, '')
    const event = body !== text && readAction(body, true)
    if (event && event.kind === 'event') return event
  }
  if (afterEvent && !timed) {
    // In 带上月记录, 上 belongs to the period rather than the verb 带上.
    const carry = (text.match(reminderPrefix)?.[1] ?? text).match(/^带(上(?:月|周|学期|季度|学年|年度|次).+)$/u)
    if (carry && material.test(carry[1])) return { kind: 'task', verb: '带', object: carry[1], title: carry[0] }
    if (/^签到(?:表|处|地点|时间|名单|记录|方式|码|要求|链接)/u.test(text)) return null
    const speech = text.match(/^(?:会上|现场|会中)?(?:还要|应|请|务必|需要|需|须|要)?(说一下|汇报|说明|报告)(.{1,20}(?:进度|进展|结果|情况))$/u)
    if (speech) return { kind: 'task', verb: speech[1] === '说一下' ? '说' : speech[1], object: speech[2], title: speech[1] + speech[2] }
  }
  return readAction(linked ? text.replace(ending, '') : text, timed)
}

/** Limit shared applicability to one continuous schedule with a single
 * audience declaration. Never propagate between paragraphs or unrelated work. */
export function meetingAudience(source: string, actions: Array<LocalAction & { optional: boolean }>) {
  if (!actions.some(a => a.kind === 'event') || actions.length < 2
    || actions.some(a => !carriedItems(a) && (a.optional || a.kind === 'task' && a.object !== '签到'
      && !/^(?:说明|报告|汇报|说)$/u.test(a.verb)))) return
  const schedule = source.trim().match(/^([^。！？!?\r\n]{1,400})(?:。(仅(?:限|由)?[^。！？!?\r\n]{2,30}(?:执行|参加|参与)))?。?$/u)
  if (!schedule) return
  const head = schedule[1].match(/^([^，,；;：:]{1,22}?(?:同学|学生|人员|志愿者|团队|队伍))(?:看这里)?(?:[：:]|[应须需请要])/u)
  if (!!head === !!schedule[2]) return
  const audience = head?.[1] ?? schedule[2]
  if (!conditionPattern.test(audience)) return
  const rest = schedule[1].slice(head?.[0].length ?? 0)
  if (/[，,；;](?:当日|同日)?[^，,；;]{0,22}(?:全体|所有|另有|其他|其余|仅限|同学|人员|学生|团队|志愿者|未录用|未入围|如果|若)/u.test(rest)) return
  return audience
}
