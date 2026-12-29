import { mediaDocument } from './materialMedia'
import { materialName } from './materialGroups'
import { singleDelivery } from './deliveryEmphasis'
import { conditionPattern, eventNoun, readAction, writtenTitle, type LocalAction } from './localActions'
import type { ScopedAction } from './noticeScope'

// An explicit time label can precede or follow the date. A bare date before
// the noun is only parallel when the previous item gave its own date.
const labeled = /^(.+?)(?:的)?(?:截止(?:日期|时间)?|期限)(?:为|是|至|到|于|[：:])?@$/u
const after = /^(.+?)(?:于|在)?@(?:(?:之?前)?截止|之?前)$/u
const before = /^(?:于|在)?@(之?前)?([^的]+)$/u
const handoff = /^(?:交|提交|上交|递交|报送|上传|交付)$/u

// A deadline without a verb may still name a separate process, such as
// the review after a submission. Do not assign its date to the nearest task.
export function unrelatedDeadline(label: string, previous: ScopedAction) {
  const match = /^(.*?)(?:截止|期限|最晚)/u.exec(label)
  if (!match) return false
  const owner = match[1].replace(/(?:之?前|时间|日期|的|于|在|为|是|[：:])+$/u, '')
  if (!owner || /^(?:(?:请|须|应|需)?(?:提交|报送|上传|上交|交付|递交|交|完成|办理)|备注|最终|统一|请|务必)$/u.test(owner)) return false
  return owner !== previous.object && owner !== previous.title && owner !== previous.verb
}

export function deadlineSubject(text: string) {
  return labeled.exec(text)?.[1] ?? after.exec(text)?.[1]
}

function dateLabel(body: string, time: ScopedAction['times'][number]) {
  return (body.slice(0, time.start) + '@' + body.slice(time.end)).replace(/\s+/gu, '')
}

export function formattedFile(text: string | undefined) {
  if (!text) return
  const match = /^(.+?)[（(](PDF|DOCX?|PPTX?|ZIP|JPE?G|PNG)[）)]$/iu.exec(text)
  if (match) return { name: match[1], extension: match[2].toUpperCase() }
}

export function formattedDeadline(body: string, time: ScopedAction['times'][number]) {
  return formattedFile(deadlineSubject(dateLabel(body, time)))
}

// The verb in 复习计划 is part of the name of the requested document.
export function writingDeadline(previous: ScopedAction, body: string, times: ScopedAction['times']) {
  if (times.length !== 1) return false
  const label = deadlineSubject(dateLabel(body, times[0]))
  const name = formattedFile(label)?.name ?? label
  return !!name && !!writtenTitle(name) && previous.materials.some(m => m.name === name)
}

export function materialDeadline(
  previous: ScopedAction, body: string, active: ScopedAction['times'],
  adjacent: boolean, documentName: RegExp, bindFormat = false,
): 'same' | 'review' | LocalAction | undefined {
  if (previous.inferred && !previous.reviewWithdrawal || !handoff.test(previous.verb) && previous.verb !== '填写' || !previous.materials.length || !active.length || body.length > 100) return
  const base = mediaDocument(previous.object)?.name ?? materialName(previous.object)
  const writing = writtenTitle(base)
  if (writing && writing !== previous.object && previous.materials[0].name === writing) previous = { ...previous, object: writing }
  const [time] = active
  const text = dateLabel(body, time)
  const header = before.exec(text)
  const subject = deadlineSubject(text)
  const name = (bindFormat ? formattedFile(subject)?.name : undefined) ?? subject
    ?? (text === previous.object + '@' ? previous.object : undefined)
    ?? (header && (header[1] || previous.times.length) ? header[2] : undefined)
  const object = name === previous.object + previous.verb ? previous.object : name
  if (object === base && previous.materials[0].name === base) previous = { ...previous, object: base }
  if (previous.verb === '填写' && object !== previous.object) {
    // Defer same-form metadata until all format constraints are available.
    // It does not imply a second submission after filling the form.
    if (formattedFile(object)?.name === previous.object) return 'review'
    return
  }
  // A named but incomplete label must not fall through to the generic
  // deadline rule: that would date every material on the prior task.
  if (!object && !/截止|期限/u.test(text)) return
  const parts = documentName.exec(object ?? text.split(/截止|期限|@/u)[0])
  if (!parts) return
  // A repeated collection name such as 论文集 may extend the document
  // suffix. It still has to match this exact, already requested object.
  const collection = parts[3] === '集' && object === previous.object
  if (!object || (parts[3] && !collection) || !adjacent || !singleDelivery(previous) || previous.reviewWithdrawal || previous.channelReview
    || previous.materials[0].choice || active.length !== 1 || !time.hasDate
    || !time.normalizedValue || time.needsConfirmation || time.proposed || time.isRangeEnd
    || !/^[\p{Script=Han}A-Za-z0-9]{2,30}$/u.test(object) || /[和及与或]|是否|可选|自愿|仅供|参考|模板|示例|格式|命名|^(?:附件|文件|材料|问题|说明)$/u.test(object)
    || conditionPattern.test(object) || (writing !== object && (eventNoun.test(object) || readAction(object, false)))) return 'review'
  if (previous.object === object) {
    return previous.times.length && previous.times[0].normalizedValue !== time.normalizedValue ? 'review' : 'same'
  }
  // A plan or reflection mentioned only as a date label is not a request to submit it.
  if (previous.channel || writing || writtenTitle(object)) return 'review'
  // A longer prefix may be a separate predicate (e.g. 发布成绩单).
  // Without a deadline marker require matching forms like 论文初稿 / 论文终稿.
  const parallel = object.length === previous.object.length
    && [...object].filter((c, i) => c !== previous.object[i]).length === 1
  if (!parallel && (parts[1].length > 2 || header && !header[1])) return 'review'
  const verb = previous.verb
  return { kind: 'task', verb, object, title: verb + object, inferred: true }
}
