import type { ScopedAction } from './noticeScope'

// A generic reception window supplies context to an immediately following
// instruction. Neither an independent deliverable nor a new procedure does.
const heading = /^(?:本次)?([\p{Script=Han}A-Za-z0-9]{0,20}(?:作业|作品))(?:的)?(?:受理|接收|收件|提交|交付|上传)?(?:(?:截止(?:日期|时间|时刻)?|期限)(?:为|是|至|到|[：:])?|窗口(?:于|在)?(?:关闭|截止))$/u
const handoff = /^(?:请|须|需|应|必须|务必|要求|请务必)*(?:提交|上交|交付|交|上传|递交|报送)/u
const otherBusiness = /申请|报名|学分|报销|证明|票据|成绩单|授权书|登记表|借用|审批|身份证|缴费|另行|另外/u

export function windowSubject(text: string) {
  const subject = heading.exec(text)?.[1]
  if (!subject || /请|提交|上传|另行|收到|完成|已经|延期|参加|此前|原定/u.test(subject)) return
  return subject
}

export function suppliesDeliveryTime(window: ScopedAction, instruction: ScopedAction, request: string) {
  if (!window.inferred || window.verb !== '提交' || window.times.length !== 1 || window.conditional
    || window.optional || window.reviewWithdrawal || window.previousDates || window.after || window.channel
    || window.materials.some(m => m.name !== window.object || m.conditional || m.format.length)) return false
  if (instruction.kind !== 'task' || instruction.inferred || instruction.times.length || instruction.after
    || instruction.optional || instruction.conditional || instruction.reviewWithdrawal || instruction.previousDates
    || !instruction.materials.length || instruction.materials.some(m => m.conditional)
    || !handoff.test(request) || otherBusiness.test(instruction.object)) return false
  const [time] = window.times
  if (!time.hasDate || !time.normalizedValue) return false
  const title = window.quote.replace(time.rawText, '').replace(/\s+/gu, '')
  return windowSubject(title) === window.object
}

// A package or format alone cannot tell students which assignment it belongs to.
// Keep the concrete files separately addressable even when the title needs context.
export function windowTitle(subject: string, instruction: ScopedAction) {
  if (instruction.materials.some(m => !/^(?:压缩包|说明文档|说明文件|源文件|可编辑源文件|电子稿|纸质稿|原文件|附件包)$/u.test(m.name))) return instruction.title
  const verb = instruction.verb === '交' ? '提交' : instruction.verb
  const title = verb + subject + '（' + instruction.object + '）'
  return title.length <= 80 ? title : instruction.title
}
