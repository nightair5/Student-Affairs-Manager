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

function handoffAction(text: string) {
  const action = readAction(text.trim().replace(ending, ''), false)
  return action?.kind === 'task' && handoff.test(action.verb) && material.test(action.object) ? action : null
}

/** Split only an independently expressed verb and object. Keep the text and
 * source positions of every piece intact, including intervening list items. */
export function linkedClauses<T extends Clause>(pieces: T[], hasTime: (value: string) => boolean) {
  const result: Array<T & { linked?: boolean; contextStart?: number }> = []
  for (let i = 0; i < pieces.length; i++) {
    let piece: T & { contextStart?: number } = pieces[i]
    const next = pieces[i + 1]
    if (/^(?:申请|办理).{1,22}时$/u.test(piece.text.trim()) && !isBackground(piece.text)
      && next && /^[，,]\s*$/u.test(next.breakBefore) && /^(?:请|应|需|须)?(?:出示|携带|提交|递交)/u.test(next.text.trim())
      && handoffAction(next.text)) {
      piece = { ...next, contextStart: piece.start, breakBefore: piece.breakBefore }
      i++
    }
    if (isBackground(piece.text)) { result.push(piece); continue }
    const directive = companion.exec(piece.text.trimEnd())
    if (directive) {
      const end = piece.text.trimEnd().length - directive[1].length - directive[2].length
      const event = piece.text.slice(0, end)
      if (hasTime(event) && readAction(event, true)?.kind === 'event') {
        result.push({ ...piece, end: piece.start + end, text: event })
        result.push({ ...piece, start: piece.start + end + directive[1].length, text: directive[2], breakBefore: directive[1], linked: true })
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
    || actions.some(a => a.optional || a.kind === 'task' && a.object !== '签到'
      && !/^(?:说明|报告|汇报|说)$/u.test(a.verb))) return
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
