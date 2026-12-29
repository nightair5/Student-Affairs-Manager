import { conditionPattern, isBackground, optionalPattern, readAction, revisionPattern, type LocalAction } from './localActions'
import { extractLocalTimes, type LocalTimeMatch } from './localTime'

interface Attachment {
  name: string
  quote: string
  conditional: boolean
  format: string[]
}

export interface ScopedAction extends LocalAction {
  quote: string
  conditional: boolean
  optional: boolean
  times: LocalTimeMatch[]
  materials: Attachment[]
}

const adjunct = /(?:随(?:表|文|件|申请|材料|报名表)?(?:一并)?附(?:上|带)?|一并附(?:上)?|附带|另附|须附|需附|附上)(.+)$/u
const listIntro = /(?:所需材料|材料清单|附件材料|附件说明|交付物|交付内容|交付件|补录材料|材料|包括|须交|要用|含)(?:列明|包括|含|是|为|有|如下)?[：:]?(.*)$/u
const artifact = /表(?:单)?|单|证(?:书|明)?|报告|说明|稿|文稿|文件|文档|录音|视频|PPT|幻灯片|记录|协议|问卷|图表|海报|卡|票据|复印件|链接|提纲|问题|授权书|简历|材料|名单|论文|代码|压缩包|综述|声明|摘要|件|成片|反思|方案|数据|作品|陈述|文书|同意书|函|照片|书|扫描版|信/iu
const submission = /^(?:提交|上传|填写|打印|下载|交付|附|递交|交|报送|制作|撰写|携带|出示|带|带来|带上|领取|发送|上交|补交)$/u
const conjunction = /(?<=.)并(?:且|同时)?(?=(?:另|请|于|在|按|把|将|提交|上传|交|发送|参加|回复|确认|报告|准备|携|带|签到|完成|附(?!件)))/gu

function attachments(object: string, quote: string, conditional: boolean, explicitList = false): Attachment[] {
  return object.split(/[、和及与]/u).flatMap(part => {
    const format = part.match(/\b(?:PDF|DOCX?|PPTX?|ZIP|JPE?G|PNG)\b|PDF|A[0-5]|竖版|横版/giu) ?? []
    const name = part.replace(/^(?:[各每]?(?:一份|一张|一个)|盖章后的|签字后的|签字的|好)+/u, '')
      .replace(/(?:各一份|均须提供|都要一份|缺一不可|都要有|为可选材料|可选|不作强制要求|由申请人自愿附上|有就放|是办理所需|一式\d+份|格式|等材料)$/u, '')
      .replace(/(?:PDF|DOCX?|A[0-5]|竖版|横版)/giu, '').replace(/(?:交至|发至|上传至|到系统|至平台|至邮箱|至指定).*/u, '')
      .replace(/^\d+(?:字|分钟|页)/u, '').trim()
    if (!name || name.length > 50 || /^(?:材料|附件|格式|文件|电子版|参加|报名|签到|是否参加|至.*|需.*)$/u.test(name) || !explicitList && !artifact.test(name)) return []
    return [{ name, quote, conditional, format }]
  })
}

function materialList(text: string, quote: string): Attachment[] {
  if (/(?:格式|命名|联系方式|提交|上传|审核|办理|参加|使用|时间|截止)/u.test(text)) return []
  const list = listIntro.exec(text)?.[1]
  const names = list || (/(?:、|各一份|可选|自愿附上|均须提供|不作强制|缺一不可|都要有)/u.test(text) ? text : '')
  if (!names || /^(?:藏在|须|应|需|先|不|备齐|为$)/u.test(names)) return []
  return attachments(names, quote, optionalPattern.test(text), !!list)
}

function clauses(source: string) {
  // Retain original positions: reconstructing punctuation invalidates verbatim evidence.
  const pieces: Array<{ start: number; end: number; text: string; breakBefore: string }> = []
  let previous = 0
  for (const match of source.matchAll(/[^，,；;。！!？?\r\n]+/gu)) {
    const start = match.index
    const clause = match[0]
    let cursor = 0
    for (const join of clause.matchAll(conjunction)) {
      if (/^(?:如|若|当)/u.test(clause) && /(?:的同学|的学生)/u.test(clause.slice(join.index))) continue
      const end = start + join.index
      pieces.push({ start: start + cursor, end, text: clause.slice(cursor, join.index), breakBefore: source.slice(previous, start + cursor) })
      cursor = join.index + join[0].length
      previous = end
    }
    const end = start + clause.length
    pieces.push({ start: start + cursor, end, text: clause.slice(cursor), breakBefore: source.slice(previous, start + cursor) })
    previous = end
  }
  return pieces.filter(piece => piece.text.trim())
}

function withoutTimes(text: string, times: LocalTimeMatch[]) {
  for (const time of [...times].reverse()) text = text.slice(0, time.start) + text.slice(time.end)
  return text.replace(/\s+/gu, '')
}

function updateDates(times: LocalTimeMatch[], text: string) {
  const marker = text.search(revisionPattern)
  if (marker >= 0) return times.filter(time => time.start > marker)
  return times
}

/** Resolve local scope before allocating graph ids. A condition, a deadline or an
 * attachment can belong to a different clause, but is never a separate task by itself. */
export function scopeNotice(source: string, referenceTime: Date, zone: string): ScopedAction[] {
  const items: ScopedAction[] = []
  let priorDate: string | undefined
  let conditionStart: number | undefined
  let header: { time: LocalTimeMatch; start: number } | undefined
  let pending: Attachment[] = []
  let lastStart = 0
  for (const piece of clauses(source)) {
    const previous = items.at(-1)
    const hardBreak = /[。！？!?\n]/u.test(piece.breakBefore)
    const line = piece.text.trim()
    const bullet = /^(?:[-*•]|\d+[、.]|[（(]\d+[）)])/u.test(line)
    if (hardBreak && !bullet) header = undefined
    if (hardBreak && !/同日|当日|次日|第二天/u.test(line)) priorDate = undefined
    if (hardBreak) conditionStart = undefined
    const times = extractLocalTimes(piece.text, referenceTime, zone, priorDate)
    const text = withoutTimes(piece.text, times)
    const active = updateDates(times, piece.text).map(time => ({
      ...time, rawText: time.rawText + (piece.text.slice(time.end).match(/^\s*(?:之前|前)/u)?.[0] ?? ''),
    }))
    if (times.length) priorDate = active.at(-1)?.normalizedValue?.slice(0, 10)
    if (isBackground(text)) {
      conditionStart = undefined
      continue
    }
    const revised = revisionPattern.test(text)
    if (previous && revised && active.length && /^(?:现|时间|日期|截止时间|现已)?(?:改|调整|更正|延期|推迟|延长|提前|变更|现在是)/u.test(text)) {
      previous.times = active
      previous.quote = source.slice(lastStart, piece.end).trim()
      continue
    }
    // A premise such as "如已报名" describes applicability, not a new registration.
    if (conditionStart === undefined && !active.length && conditionPattern.test(text)
      && !/(?:须|还要|需|请|务必|记得|可在|可于|随表附)/u.test(text)
      && /^(?:若|如|仅限)|(?:的|后|者|的话)$/u.test(text)) {
      conditionStart = piece.start
      continue
    }
    const quoteStart = conditionStart ?? piece.start
    const quote = source.slice(quoteStart, piece.end).trim()
    if (previous && !hardBreak && /^(?:任选|二选一|任选其一|三选一)/u.test(text)) {
      previous.quote = source.slice(lastStart, piece.end).trim()
      previous.materials.forEach(m => { m.conditional = true })
      continue
    }
    if (previous?.kind === 'event' && !hardBreak && !previous.times.length && active.length
      && /^(?:在|地点|时间|举行|召开|于|安排|定于|.*(?:举行|召开)$)/u.test(text) && !/提交|上传|确认|回复/u.test(text)) {
      previous.times = active
      previous.location = text.match(/在(.+?)(?:举行|召开|$)/u)?.[1] ?? previous.location
      previous.quote = source.slice(lastStart, piece.end).trim()
      continue
    }
    const joined = /并/u.test(piece.breakBefore)
    const optional = optionalPattern.test(quote) || !!(joined && previous?.optional)
    const conditional = conditionStart !== undefined || conditionPattern.test(text) || !!(joined && previous?.conditional)
    const attached = adjunct.exec(text)
    if (attached && !times.length && previous?.kind === 'task' && !/提交|上传|报送/u.test(text.slice(0, attached.index))) {
      previous.materials.push(...attachments(attached[1], quote, conditional || optional, true))
      previous.quote = source.slice(lastStart, piece.end).trim()
      conditionStart = undefined
      continue
    }
    // A requirement about a previously named form belongs to that form even
    // when an intervening meeting or preparation step is closer in the text.
    if (!active.length && /(?:需要|须|应|必须|需)(?:加盖|盖章|签字|签名)/u.test(text)) {
      const owners = items.flatMap(item => item.materials).filter(m => text.startsWith(m.name))
      if (owners.length === 1) {
        owners[0].format.push(line)
        owners[0].quote = line
        continue
      }
    }
    const pendingDelivery = pending.length && active.length && text.match(/^(?:请|于|前|在|后|关闭)*(交|提交|上传|交付|报送|传上去)(?:截止.*)?$/u)
    const action = pendingDelivery
      ? readAction(pendingDelivery[1] + pending.map(m => m.name).join('、'), true)
      : readAction(text, !!active.length)
    if (!action) {
      if (active.length && /^(?:[：:]*|(?:安排|时间|要求|节点|事项)(?:如下)?[：:]?)$/u.test(text)) {
        header = { time: active[0], start: piece.start }
      } else if (active.length && previous && !previous.times.length && !hardBreak && /截止|期限|最晚|备注/u.test(text)) {
        previous.times = active
        previous.quote = source.slice(lastStart, piece.end).trim()
      } else {
        const list = materialList(text, quote)
        if (previous?.kind === 'task' && list.length && !hardBreak && !/先说|附件说明/u.test(text)) {
          previous.materials.push(...list)
          previous.quote = source.slice(lastStart, piece.end).trim()
        } else if (list.length) pending.push(...list)
        else if (previous?.kind === 'task' && /(?:格式|命名|盖章|签字|文件名)/u.test(text)) {
          const owners = previous.materials.filter(m => text.includes(m.name) || previous.materials.length === 1)
          for (const m of owners) m.format.push(line)
          if (owners.length) previous.quote = source.slice(lastStart, piece.end).trim()
        }
      }
      continue
    }
    const shared = previous?.kind === action.kind && joined && !active.length && previous.times.length === 1
    const selectedTimes = active.length ? active : header && bullet ? [header.time] : shared ? previous.times : []
    const start = header && bullet ? header.start : shared || joined && conditional ? lastStart : quoteStart
    const item: ScopedAction = {
      ...action, quote: source.slice(start, piece.end).trim(), times: selectedTimes,
      optional, conditional, materials: [],
    }
    if (action.kind === 'task') {
      item.materials = pending
      pending = []
      if (!pendingDelivery && (submission.test(action.verb) || artifact.test(action.object))) {
        item.materials.push(...attachments(action.object, quote, /或|任选/u.test(action.object)))
      }
    }
    items.push(item)
    conditionStart = undefined
    lastStart = start
  }
  return items
}
