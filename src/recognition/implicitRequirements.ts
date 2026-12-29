import type { ScopedAction } from './noticeScope'
import { conditionPattern, isBackground, optionalPattern, readAction } from './localActions'
import { extractLocalTimes } from './localTime'

const work = /(?:图表|海报|说明|报告|论文|文稿|方案|摘要|视频|录音|源文件|作品|成片|幻灯片|PPT)$/iu
const document = /(?:表|单|证|证明|卡|复印件|原件|照片|协议|书|函)$/u
const background = /附件|参考|[示样范]例|示范|模板|样本|旧版|历史|历年|往年|去年|上届|查询|格式|命名|作废|学校|学院|老师|导师|教师|主办方|班长|系统/u

function namedList(list: string, procedure: boolean) {
  const names = list.split(/[、和及与加+＋]/u).map(name => name.trim())
  if (names.length < 2 || names.length > 20 || new Set(names).size !== names.length || names.join('、').length > 78) return null
  for (const name of names) {
    if (!/^[\p{Script=Han}A-Za-z0-9]{2,24}$/u.test(name) || /[或若不无仅需须的]/u.test(name)
      || background.test(name) || conditionPattern.test(name) || optionalPattern.test(name)
      || isBackground(name) || readAction(name, false) || !(work.test(name) || procedure && document.test(name))) return null
  }
  return names
}

/** Use only when ordinary extraction found no actions. Keep an administrative
 * checklist informational. Only a separate, adjacent deadline can support
 * proposing delivery of a complete set of works. Never infer how to submit. */
export function implicitRequirements(source: string, referenceTime: Date, zone: string): ScopedAction | { kind: 'review'; quote: string } | null {
  const quote = source.trim().replace(/[。！!]$/u, '').trimEnd()
  if (quote.length > 320 || /[？?\r\n]/u.test(quote)) return null
  const parts = quote.split(/[，,；;。]/u).map(part => part.trim())
  if (parts.length > 2 || !parts[0] || parts[0].length > 160) return null

  const procedure = /^(.+?)(?:均|都)?(?:是|为)办理所需(?:材料)?$/u.exec(parts[0])
  if (procedure) {
    const required = namedList(procedure[1], true)
    if (!required) return null
    if (parts.length === 2) {
      // Only a separately named reference may be omitted from this quote.
      const ref = /^(?:附件)?《([^《》]{1,32})》(?:在附件[里中]?)?(?:只|仅)供(?:查询|查阅|参考)$/u.exec(parts[1])
      if (!ref || required.some(name => ref[1].includes(name))) return null
    }
    return { kind: 'review', quote: parts[0] }
  }

  if (parts.length !== 2 || !/[，,]/u.test(quote)) return null
  const names = namedList(parts[0], false)
  if (!names) return null
  const line = parts[1]
  const times = extractLocalTimes(line, referenceTime, zone)
  const time = times[0]
  if (times.length !== 1 || !time.hasDate || !time.normalizedValue || time.needsConfirmation || line.length - time.start > 160) return null
  const prefix = line.slice(0, time.start).replace(/\s+/gu, '')
  const suffix = line.slice(time.end).trim()
  const deadline = /^(?:截止(?:时间|日期)?|最晚|最迟|期限)(?:为|是|至)?[：:]?$/u.test(prefix)
  const reminder = /^(?:备注(?:[里中]的?)?)?(?:时间|日期)?(?:别(?:漏|忘|错过)了?)?[：:]?$/u.test(prefix)
  if (!deadline && !reminder) return null
  if (!(deadline && !suffix) && !/^(?:之)?前$/u.test(suffix)) return null

  const object = names.join('、')
  return {
    kind: 'task', verb: '交付', object, title: '交付' + object, quote, inferred: true, optional: false, conditional: false,
    times: [{ ...time, rawText: line.slice(time.start) }],
    materials: names.map(name => ({ name, quote, conditional: false, format: [] })),
  }
}
