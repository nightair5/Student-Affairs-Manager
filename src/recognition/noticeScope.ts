import { suppliesDeliveryTime, windowSubject, windowTitle } from './deliveryWindow'
import { asksAboutDelivery, asksIfRequired, canRoute, deliveryAction, deliveryRoute, extraDelivery, labeledRoute, parallelHandIn, type DeliveryChannel } from './deliveryChannel'
import { stageClauses, type NoticeStage } from './stageClauses'
import { allMustAttend, roleHeading, selectionSchedule } from './noticeActor'
import { adjacentRequirement, materialFields, startsEnclosure } from './materialFields'
import { deliveryWording } from './deliveryWording'
import { groupedDeadlines } from './groupedDeadlines'
import { bindMediaRequirements, mediaAttachment } from './materialMedia'
import { countedDeadline, countedMaterials } from './materialQuantity'
import { formattedFile, materialDeadline, unrelatedDeadline, writingDeadline } from './materialDeadline'
import { adjacentOptions, maskFormats, materialName, materialParts, noticeClause, splitMaterials, voluntaryMaterial } from './materialGroups'
import { deadlineBlocks } from './deadlineBlocks'
import { actorContext, audienceText } from './actorContext'
import { meetingTiming } from './afterMeeting'
import { delegatedEndorsement, optionalEndorsement, skipOptionalEndorsements, withdrawnEndorsement } from './formEndorsement'
import { datedSignature, signatureRequirements, studentDelivery } from './staffEndorsement'
import { formChanges } from './formChanges'
import { delegatedHandIn, monitorHandIn, earlierForms, formHandoff, orderedAfter, orderedClauses, preparedDelivery, prerequisite, formPreparations } from './orderedActions'
import { citeDelivery, deliveryEmphasis, questionDelivery, repeatsDelivery, singleDelivery } from './deliveryEmphasis'
import { collectiveWithdrawal } from './collectiveWithdrawal'
import { withdrawal, type WithdrawalNote } from './withdrawn'
import { monthHeadings } from './monthHeading'
import { dailyHeadingScope } from './uncertainFacts'
import { attachAttribute, holdForReview, inlineAttribute, pendingAttribute, pendingEvent, tentativeClock } from './timingNotes'
import { changeAdjacentMeeting, correctionClauses, effectiveDates, implicitDeadline, linkedMeeting, reviseShift, shiftBoundary, shiftDeadline } from './dateCorrection'
import { carriedItems, choiceSuffix, linkedClauses, readLinkedAction } from './linkedActions'
import { completedForm, endingFill, startingDelivery, sharesForm, courseDocumentSuffix, writtenTitle, deliveryContrast, completedStatement, scopedSubmission, submissionAudience, candidateAudience, conditionPattern, isPremise, isBackground, readAction, type LocalAction } from './localActions'
import { applicationAt } from './applicationScope'
import { detachedDeadline, extractLocalTimes, type LocalTimeMatch } from './localTime'
import { bindFormatObjects } from './scopeObject'
import { laterSameDayClocks } from './scopeAnchor'
import { attendanceClauses, optionalCarry } from './attendanceScope'
import { responseClauses } from './responseTiming'
import { bindShiftResponses } from './shiftScope'
import { bindVenue, labelledVenue } from './eventVenue'
import { bindEventContext } from './eventContext'

interface Attachment {
  name: string
  quantity?: number
  quote: string
  conditional: boolean
  format: string[]
  naming?: string[]
  choice?: boolean
  fieldQuotes?: string[]
  channel?: DeliveryChannel | null
}

export interface ScopedAction extends LocalAction {
  quote: string
  conditional: boolean
  roleQuote?: string
  contextQuote?: string
  stage?: NoticeStage
  optional: boolean
  times: (LocalTimeMatch & { proposed?: boolean })[]
  venueNote?: string
  venueConflict?: boolean
  previousDates?: string[]
  reviewWithdrawal?: 'status' | { deliveryQuote: string }
  channel?: DeliveryChannel
  channelReview?: string
  after?: { quote: string; title: string }
  materials: Attachment[]
  attributedFields?: { start: number; end: number; files?: Attachment[] }[]
}

const adjunct = /(?:随(?:表|文|件|申请|材料|报名表)?(?:一并)?附(?:上|带)?|一并附(?:上)?|附带|(?:另|须|需)附(?:上(?!学期|学年))?|附(?=上学(?:期|年))|附上)(.+)$/u
const listIntro = /(?:附件材料清单|所需材料|材料清单|附件材料|附件说明|交付物|交付内容|交付件|补录材料|材料|包括|须交|要用|含)(?:列明|包括|含|是|为|有|如下)?[：:]?(.*)$/u
const artifact = /表(?:单)?|单|证(?:书|明)?|报告|说明|稿|文稿|文件|文档|录音|视频|PPT|幻灯片|记录|协议|问卷|回执|图表|流程图|设计图|海报|卡|票据|复印件|链接|提纲|问题|授权书|简历|材料|名单|论文|代码|压缩包|综述|声明|摘要|件|成片|反思|方案|数据|作品|陈述|文书|同意书|函|照片|书|扫描版|信|(?:奖状|护照)$/iu
const documentName = new RegExp('^(.*)(' + artifact.source + '|' + courseDocumentSuffix.source + ')(.*)$', 'iu')
const courseDocument = new RegExp(courseDocumentSuffix.source + '$', 'u')
const submission = /^(?:提交|上传|填写|打印|下载|交付|附|递交|交回|交|报送|制作|撰写|携带|出示|带|带来|带上|领取|发送|上交|补交)$/u
const conjunction = /(?<=.)(?:并(?:且|同时)?|之后再|然后|后再|再|但是?)/gu
const joinedLead = /^(?:另|请|于|在|按|把|将|提交|上传|交|发送|参加|回复|确认|报告|准备|携|带|签到|完成|附(?!件))/u

type MaterialContext = 'carry' | 'submission' | 'decision' | 'preparation'

function materialContext(action: LocalAction, carry: boolean, handoff: boolean): MaterialContext | undefined {
  if (carry) return 'carry'
  if (handoff && !action.inferred) return 'submission'
  if (/^(?:确定|定|确认|核对)$/u.test(action.verb)) return 'decision'
  if (action.verb === '准备') return 'preparation'
}

function attachments(object: string, quote: string, conditional: boolean, explicitList = false,
  context?: MaterialContext): Attachment[] {
  // Check each object independently. A concrete course document does not
  // turn a neighbouring action or a request for information into a file.
  const recognized = (name: string) => {
    if (context === 'carry') return true
    if (name.includes('或') && name.split(/或者?/u).some(writtenTitle)) return false
    if (writtenTitle(name) && (!explicitList && context !== 'submission' && context !== 'preparation'
      || /是否|能否|可否|口头|^(?:谈谈|确认|确定|核对|回复)/u.test(name))) return false
    // “确定论文题目” names a decision. “提交论文题目确认表” names a form.
    if (context === 'decision' && /(?:问题|题目|选题|主题|标题|时间|日期|方向|对象|方法)$/u.test(name)) return false
    if (context === 'preparation' && name.endsWith('问题')) {
      // A specified set or a written list can be checked off independently.
      if (name.includes('口头')) return false
      return /(?:书面|纸质|电子版)|[\d一二两三四五六七八九十百]+[个条组份道项][\p{Script=Han}A-Za-z]{2,20}问题$/u.test(name)
    }
    if (name.endsWith('信息')) return false
    if (artifact.test(name.replace(/信息/gu, ''))) return true
    if (!explicitList && context !== 'submission' || name.includes('或') || !courseDocument.test(name)) return false
    const join = name.indexOf('并')
    return join < 0 || !readAction(name.slice(join + 1), false)
  }
  const media = context === 'submission' && mediaAttachment(object, quote, conditional, documentName)
  if (media && recognized(media.name)) return [media]
  return materialParts(object, quote, recognized).flatMap(part =>
    attachmentList(part.value, part.quote, conditional, explicitList, recognized))
}

function attachmentList(object: string, quote: string, conditional: boolean, explicitList: boolean, recognized: (name: string) => boolean): Attachment[] {
  const cleaned = object.slice(0, maskFormats(object).replace(choiceSuffix, '').length)
  const alternatives = splitMaterials(cleaned, /或者?/gu)
  const differentMaterials = alternatives.length > 1 && alternatives.every(part => recognized(materialName(part)))
  const parts = differentMaterials ? alternatives : splitMaterials(cleaned)
  const choose = differentMaterials || cleaned !== object && parts.length > 1
  return parts.flatMap(part => {
    const format = part.match(/\b(?:PDF|DOCX?|PPTX?|ZIP|JPE?G|PNG)\b|PDF|A[0-5]|竖版|横版/giu) ?? []
    const base = materialName(part)
    const name = (writtenTitle(base) ?? formattedFile(base)?.name ?? base).replace(/^(?:PDF|DOCX?|PPTX?|ZIP|JPE?G|PNG)(?:或(?:PDF|DOCX?|PPTX?|ZIP|JPE?G|PNG))+(?:格式)?的?/iu, '')
      .replace(/^(?:[各每]?(?:一份|一张|一个)|盖章后的|签字后的|签字的|好)+/u, '')
      .replace(/(?:各一份|均须提供|都要一份|缺一不可|都要有|为可选材料|可选|不作强制要求|由申请人自愿附上|有就放|是办理所需|一式\d+份|格式|等材料)$/u, '')
      .replace(/(?:PDF|DOCX?|A[0-5]|竖版|横版)/giu, '').replace(/(?:交至|发至|上传至|到系统|至平台|至邮箱|至指定).*/u, '')
      .replace(/^\d+(?:字|分钟|页)/u, '').trim()
    if (!name || name.length > 50 || /^(?:材料|附件|格式|文件|电子版|参加|报名|签到|是否参加|至.*|需.*)$/u.test(name) || !explicitList && !recognized(name)) return []
    return [{ name, quote, conditional: conditional || choose, choice: choose && !conditional, format }]
  })
}

/** Replace a generic heading, never a concrete work or extra attachment.
 * Keep the original assertion, evidence, selection and time precision. */
function resolveDeliveryLabel(action: ScopedAction, text: string, list: Attachment[]) {
  if (action.times.length !== 1 || action.materials.length !== 1 || action.materials[0].name !== action.object
    || action.materials[0].format.length || action.materials[0].conditional
    || !/^(?:提交|上传|交付|报送|递交|交|上交)$/u.test(action.verb) || list.some(item => item.conditional)) return
  const label = action.object.replace(/^(?:通知|提示|提醒|说明)[：:]/u, '')
  const delivery = action.inferred && (label.endsWith('交付') || /交付(?:期限|截止)/u.test(action.quote))
    && /^交付(?:内容|物|件)/u.test(text)
  const category = label.match(/^(.+)材料$/u)?.[1]
  if (!delivery && !(category && list.some(item => item.name.startsWith(category)))) return
  const object = text.match(/^(?:交付(?:内容|物|件))?(?:包括|包含|含|为|是)[：:]?(.+)$/u)?.[1]
  if (!object || /或|可选|任选|不限于|示例|例如|参考|等[材料文件]*$/u.test(object)) return
  const parts = object.split(/[、和及与]/u)
  if (parts.length !== list.length || parts.some((name, i) => name !== list[i].name || !artifact.test(name))) return
  const verb = delivery ? '交付' : action.verb
  if ((verb + object).length > 80) return
  action.verb = verb
  action.object = object
  action.title = verb + object
  action.materials = []
}

function materialList(text: string, quote: string): Attachment[] {
  if (/(?:格式|命名|联系方式|提交|上传|审核|办理|参加|使用|时间|截止)/u.test(text)) return []
  if (/(?:规格|文件名|范本|示例|模板|参考资料)/u.test(text)) return []
  const list = listIntro.exec(text)?.[1] ?? text.match(/^附件[^：:]{0,20}[：:](.+)$/u)?.[1]
  const names = list || (/(?:、|各一份|可选|自愿附上|均须提供|不作强制|缺一不可|都要有)/u.test(text) ? text : '')
  if (!names || /^(?:藏在|见附件|须|应|需|先|不|备齐|为$)/u.test(names)) return []
  return attachments(names, quote, voluntaryMaterial(text), !!list)
}

function clauses(source: string, readTimes: (text: string) => LocalTimeMatch[]) {
  // Retain original positions: reconstructing punctuation invalidates verbatim evidence.
  const pieces: Array<{ start: number; end: number; text: string; breakBefore: string }> = []
  let previous = 0
  for (const match of maskFormats(source).matchAll(noticeClause)) {
    const start = match.index
    const clause = source.slice(start, start + match[0].length)
    let cursor = 0
    const done = clause.includes('已') && clause.includes('并') && completedStatement(withoutTimes(clause, readTimes(clause)))
    let clocks: LocalTimeMatch[] | undefined
    for (const join of clause.matchAll(conjunction)) {
      const after = join.index + join[0].length
      const next = clause.slice(after)
      const parallel = join[0].startsWith('并')
      // The left verb has no object. Splitting would discard its date or negation.
      if (parallel && sharesForm(clause.slice(cursor, join.index), next)) continue
      // 一并附 is one attachment predicate, not a second instruction.
      if (parallel && clause[join.index - 1] === '一' && next.startsWith('附')) continue
      const print = /^打印(?!机)./u.test(next) && clause[join.index - 1] !== '合' && !isBackground(clause)
      if (join[0].startsWith('但')) {
        if (!deliveryContrast(clause.slice(cursor, join.index), next)) continue
      } else if (!parallel || !joinedLead.test(next) && !startingDelivery.test(next) && !print && !startsEnclosure(next)) {
        // Split before the second clock, so a later “开会后” cannot
        // absorb both dates into the first action in orderedClauses.
        if (clause.length > 240 || /的(?:同学|学生|团队|队伍|申请人|人员)|或(?:者)?|任选|二选一|仅供|供参考/u.test(clause)) continue
        clocks ??= readTimes(clause)
        const offset = after + next.length - next.trimStart().length
        if (!clocks.some(t => t.start === offset && (t.hasClock || t.hasDate))
          || !clocks.some(t => t.start >= cursor && t.end <= join.index)) continue
        const first = clause.slice(cursor, join.index)
        const leftTimes = readTimes(first)
        const leftText = withoutTimes(first, leftTimes)
        if (isBackground(leftText) || /(?:合|归|兼)$|^(?:如|若|当|凡)|是否|能否|要不要/u.test(leftText)) continue
        const short = leftText.includes('填') && deliveryWording(first, leftTimes, '', documentName)
        const left = readAction(short ? short.route.text : leftText, true)
        if (!left && (!parallel || !endingFill.test(leftText))) continue
        if (left?.inferred || !parallel && left?.kind !== 'task') continue
        const stamps = readTimes(next)
        const rightText = withoutTimes(next, stamps)
        const handIn = startingDelivery.exec(rightText.replace(/^(?:之?前)/u, ''))
        if (!left && !handIn) continue
        const right = readAction(rightText, true)
        const form = parallel && left && endingFill.test(left.verb) && handIn?.[2] === ''
        if (!form && (!right || right.inferred || !parallel && right.kind !== 'event')
          && !meetingTiming(next, stamps, withoutTimes)) continue
      }
      if (done && !/^(?:于|在|另)/u.test(clause.slice(join.index + join[0].length))) continue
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
  let remaining = ''
  let cursor = 0
  for (const time of times) {
    // In a range, “到” joins two clock readings. Elsewhere it can introduce a real venue.
    if (!time.isRangeEnd) remaining += text.slice(cursor, time.start)
    cursor = time.end
  }
  return (remaining + text.slice(cursor)).replace(/\s+/gu, '')
}

/** Resolve local scope before allocating graph ids. A condition, a deadline or an
 * attachment can belong to a different clause, but is never a separate task by itself. */
export function scopeNotice(source: string, referenceTime: Date, zone: string, notes: WithdrawalNote[] = [], unresolved: string[] = []): ScopedAction[] {
  const items: ScopedAction[] = []
  const removed = new Set<ScopedAction>()
  let sentenceAt = 0
  let sentenceStart = 0
  const sameDayClocks = laterSameDayClocks(source, referenceTime, zone)
  let priorDate: string | undefined
  let conditionStart: number | undefined
  let pendingStatus: { start: number; object: string } | undefined
  let header: { time: LocalTimeMatch; start: number } | undefined
  let pending: Attachment[] = []
  let procedure: { subject: string; start: number } | undefined
  let lastStart = 0
  let pendingInterval: { times: LocalTimeMatch[]; start: number } | undefined
  const readTimes = (text: string) => extractLocalTimes(text, referenceTime, zone)
  const fields = materialFields(attachments, unresolved)
  const forms = earlierForms(source, readTimes, notes)
  const preparedChecks = new Map<ScopedAction, string>()
  const signatures = signatureRequirements()
  let pendingSignature: ReturnType<typeof datedSignature>
  const formSteps = formChanges(source, notes)
  const withdrawals = collectiveWithdrawal(source, notes)
  const groups = groupedDeadlines(source, documentName, notes)
  const deadlines = deadlineBlocks(source, readTimes)
  const months = monthHeadings(clauses(source, readTimes), readTimes)
  const staged = stageClauses(months.pieces, readTimes)
  const steps = orderedClauses(staged.pieces, s => withoutTimes(s, readTimes(s)))
  const formatted = bindFormatObjects(steps, readTimes)
  const pieces = bindShiftResponses(source, formatted, readTimes, withoutTimes)
  let lastEnd = -1
  const carriedMeetings = new Map<ScopedAction, ScopedAction>()
  let carrying: { event: ScopedAction; task: ScopedAction; start: number } | undefined
  let previousEnd = 0
  const applyHeading = dailyHeadingScope()
  let resolveActor = actorContext()
  let previousStage: NoticeStage | undefined
  let unclearAudience: ScopedAction | undefined
  const linkedPieces = linkedClauses(pieces, text => {
    const times = readTimes(text)
    return times.length ? withoutTimes(text, times) : undefined
  }, source)
  const corrected = correctionClauses(source, linkedPieces, readTimes, withoutTimes)
  const replies = responseClauses(corrected, readTimes, withoutTimes)
  for (const piece of attendanceClauses(source, replies, s => withoutTimes(s, readTimes(s)))) {
    const precedingSignature = pendingSignature
    pendingSignature = undefined
    const stage = staged.at(piece.start)
    const newSection = stage !== previousStage
    previousStage = stage
    const paragraph = /\n\s*\n/u.test(source.slice(previousEnd, piece.start))
      || /^\s*(?:另一个通知|另有通知|其他事项|另一条通知|另行通知|注意事项|补充说明)/u.test(piece.text)
    if (newSection || paragraph) fields.split()
    previousEnd = piece.end
    if (newSection) {
      resolveActor = actorContext()
      pendingInterval = undefined
      pendingStatus = undefined
      priorDate = undefined
      header = undefined
      pending = []
      procedure = undefined
    }
    const interval = /^[，,]$/u.test(piece.breakBefore) ? pendingInterval : undefined
    pendingInterval = undefined
    if (/[。！？!?；;\r\n]/u.test(piece.breakBefore)) { sentenceAt = items.length; sentenceStart = piece.start }
    const last = newSection ? undefined : items.at(-1)
    const previous = piece.meetingCarry && last ? carriedMeetings.get(last) ?? last : last
    // If the meeting was excluded (e.g. staff only), so is its instruction.
    if (piece.meetingCarry && (previous?.kind !== 'event' || lastEnd !== piece.start - piece.breakBefore.length)) continue
    const hardBreak = newSection || /[。！？!?\n]/u.test(piece.breakBefore)
    const line = piece.text.trim()
    if (previous && !paragraph && !removed.has(previous) && /^(?:以上|上述)/u.test(line)) {
      withdrawals.collect(items, piece, lastEnd)
    }
    const bullet = /^(?:[-*•]|\d+[、.]|[（(]\d+[）)])/u.test(line)
    if (hardBreak && !bullet) header = undefined
    const sameDayAcrossLines = /[\r\n]/u.test(piece.breakBefore) && /同日|当日/u.test(line)
    if (sameDayAcrossLines || (hardBreak && !/同日|当日|次日|第二天/u.test(line))) priorDate = undefined
    if (hardBreak) conditionStart = undefined
    if (paragraph || /[\r\n]/u.test(piece.breakBefore) && !bullet) {
      pending = []
      procedure = undefined
    }
    if (previous && !removed.has(previous) && lastEnd === piece.start - piece.breakBefore.length
      && /^[，,]$/u.test(piece.breakBefore) && piece.end - lastStart <= 500) {
      // A linked carry task does not become the owner of the meeting venue.
      const pair = carrying?.task === previous && !removed.has(carrying.event) && piece.end - carrying.start <= 500
        ? carrying : undefined
      const event = pair?.event ?? (previous.kind === 'event' ? previous : undefined)
      if (event && (!pair || carriedMeetings.has(previous)) && !/[？?]/u.test(source.charAt(piece.end))
        && changeAdjacentMeeting(event, pair?.task, line, source.slice(pair?.start ?? lastStart, piece.end).trim(),
          value => extractLocalTimes(value, referenceTime, zone, priorDate))) {
        priorDate = event.times.at(-1)?.normalizedValue?.slice(0, 10)
        lastStart = pair?.start ?? lastStart
        lastEnd = piece.end
        continue
      }
      const audience = event ? line.replace(/(?:参加|出席|参与)$/u, '') : line
      if (/^(?:只限|仅限|仅|限)/u.test(line) && roleHeading(audience) === 'restricted'
        && !/[：:]$/u.test(line) && /^\s*(?:[。！？!?；;\r\n]|$)/u.test(source.slice(piece.end))) {
        if (pair) {
          pair.event.conditional = true
          pair.event.roleQuote = line
          pair.event.quote = source.slice(pair.start, piece.end).trim()
        }
        previous.conditional = true
        unclearAudience = undefined
        previous.roleQuote = line
        previous.quote = source.slice(lastStart, piece.end).trim()
        lastEnd = piece.end
        conditionStart = undefined
        continue
      }
      if (previous === unclearAudience && allMustAttend(line)) {
        previous.conditional = false
        previous.quote = source.slice(lastStart, piece.end).trim()
        lastEnd = piece.end
        unclearAudience = undefined
        continue
      }
      const attribute = event && /会/u.test(event.title) ? line.replace(/^会议(?=地点|时间|日期)/u, '') : line
      const place = event && labelledVenue(attribute)
      if (event && place) {
        bindVenue(event, place, line)
        event.quote = source.slice(pair?.start ?? lastStart, piece.end).trim()
        lastEnd = piece.end
        continue
      }
      const field = pendingAttribute(attribute, event ?? previous)
      if (field) {
        const owner = event && (field.venue || field.timing && !/截止/u.test(attribute)) ? event : previous
        attachAttribute(owner, { ...field, note: line })
        owner.quote = source.slice(owner === event && pair ? pair.start : lastStart, piece.end).trim()
        lastEnd = piece.end
        if (field.timing) priorDate = undefined
        continue
      }
    }
    const label = labeledRoute(line, previous?.channel)
    const deliveryStep = previous && formSteps.isStep(previous)
    // “改为4月30日前交到教务处” changes more than the destination.
    if (label && !(deliveryStep && readTimes(line).length)) {
      if (previous && canRoute(previous) && previous.materials.length
        && (items.length === sentenceAt + 1 || deliveryStep) && /^[，,]\s*$/u.test(piece.breakBefore) && lastEnd === piece.start - piece.breakBefore.length) {
        previous.channel = label.name ? { name: label.name, quote: line } : undefined
        previous.channelReview = label.name ? undefined : line
        lastEnd = piece.end
        previous.quote = source.slice(lastStart, piece.end).trim()
      }
      continue
    }
    const inline = piece.subjectText ? undefined : inlineAttribute(piece.text)
    const body = inline?.body ?? piece.text
    // A shortened clause may end before a rejected revision. Its final
    // question mark belongs to that revision, not the original hand-in.
    const punctuation = source.slice(piece.start, piece.end).trim().endsWith(line) ? source.charAt(piece.end) : ''
    // The verified object in 带4月5日记录 contains a date, not a deadline.
    const allTimes = piece.meetingCarry ? [] : extractLocalTimes(body, referenceTime, zone, priorDate, months.anchors.get(piece.start))
    const wording = !piece.subjectText && !piece.meetingLabel && !piece.reply && !piece.response
      ? deliveryWording(body, allTimes, punctuation, documentName) : undefined
    const route = wording?.route ?? deliveryRoute(piece.subjectText ?? body.trim(), piece.meetingLabel ?? withoutTimes(piece.subjectText ?? body, allTimes))
    const channel = piece.revisedChannel ?? (route.name ? { name: route.name, quote: line } : undefined)
    let text = allTimes.length ? route.text.replace(/[（(][）)]/gu, '') : route.text
    text = text.replace(/^(?:报名|提交|申请|答辩)(?:之)?前(?=请|须|应|需|先|务必)/u, '')
    const availability = /^(?:提交|填写|上传).{1,40}后(?:即|就)?可(?:以)?(?:查看|查询).{0,16}(?:进度|结果|状态)$/u.test(text)
    if (availability) text = text.slice(0, text.lastIndexOf('后'))
    const gate = prerequisite(audienceText(text, line))
    if (gate !== undefined) {
      conditionStart = piece.start
      if (!gate) { priorDate = undefined; continue }
      text = gate
    }
    const actor = resolveActor(text, line, piece.breakBefore, bullet, piece.replyLead)
    if (actor.reset && conditionStart !== piece.start) conditionStart = undefined
    text = actor.text
    const status = submissionAudience(text)
    const inherited = !actor.reset && /^[，,]\s*$/u.test(piece.breakBefore) ? pendingStatus : undefined
    pendingStatus = undefined
    const neighbor = previous && items.length === sentenceAt + 1 && !removed.has(previous)
      && lastEnd === piece.start - piece.breakBefore.length && /^[，,]$/u.test(piece.breakBefore)
      && piece.end - lastStart <= 450 && previous.stage === stage ? previous : undefined
    if (neighbor && !inline && !channel && !piece.delivery && !piece.subjectText && !piece.withdrawn && !piece.tentative
      && conditionStart === undefined && !stage?.audience && actor.role !== 'restricted' && !/[？?]/u.test(punctuation)) {
      pendingSignature = datedSignature(neighbor, route.text, allTimes, line, piece.end)
      if (pendingSignature) {
        signatures.remember(pendingSignature)
        priorDate = undefined
        continue
      }
    }
    const delegated = monitorHandIn(text) || channel && delegatedHandIn(text) || delegatedEndorsement(text)
    if (delegated && text.includes('班长')) notes.push({ field: '提交要求', quote: line, message: '该步骤由班长交件，请核对是否适用于你。' })
    if (delegated || actor.heading || actor.role === 'staff' || completedStatement(text)) {
      // A reported date cannot anchor a later, otherwise undated clock.
      priorDate = undefined
      conditionStart = undefined
      pending = []
      procedure = undefined
      continue
    }
    if (status && !status.request) {
      pendingStatus = { start: piece.start, object: status.object }
      priorDate = undefined
      continue
    }
    const audienceStatus = status ?? inherited
    if (audienceStatus) {
      conditionStart = inherited?.start ?? piece.start
      const object = artifact.test(audienceStatus.object) || audienceStatus.object.endsWith('作业') ? audienceStatus.object : ''
      text = scopedSubmission(status?.request ?? text, object)
      if (!text) { conditionStart = undefined; continue }
    }
    // A date before “的同学” can describe the status being checked.
    const times = status ? allTimes.filter(time => time.start > piece.text.indexOf(status.boundary)) : allTimes
    const meeting = meetingTiming(body, times, withoutTimes, piece.reply?.verb)
    if (meeting?.ignored) { conditionStart = undefined; priorDate = undefined; continue }
    if (meeting) text = meeting.text
    const { current, previousDates } = effectiveDates(piece.text, applyHeading(piece.text, meeting?.times ?? times, piece.breakBefore), piece.withdrawn)
    if (piece.oldNote) previousDates.push(piece.oldNote)
    const provisional = piece.tentative || tentativeClock(body, current)
    // An unconfirmed proposal does not invalidate the original date.
    if (piece.tentative) previousDates.length = 0
    if (times.length) priorDate = provisional || inline?.timing ? undefined : current.at(-1)?.normalizedValue?.slice(0, 10)
    if (provisional) text = text.replace(/^(?:拟于|暂定(?:于|为)?)/u, '')
    const resolved = current.map(time => ({
      ...time, ...(!time.normalizedValue && sameDayClocks.get(piece.start + time.start)),
      rawText: time.rawText + (piece.text.slice(time.end).match(/^\s*(?:之前|前)/u)?.[0] ?? ''),
    }))
    const active = provisional ? resolved.map(holdForReview) : resolved
    if (neighbor && neighbor.times[0]?.calendarShift && reviseShift(neighbor, piece.text, times,
      source.slice(lastStart, piece.end).trim(), source.slice(piece.end, piece.end + 452), readTimes)) {
      priorDate = undefined
      lastEnd = piece.end
      conditionStart = undefined
      continue
    }
    if (neighbor && /[天日]$/u.test(line) && shiftBoundary(source, piece.end, neighbor, readTimes)
      && shiftDeadline(neighbor, line, source.slice(lastStart, piece.end).trim(), zone)) {
      priorDate = undefined
      lastEnd = piece.end
      conditionStart = undefined
      continue
    }
    const emphasis = !times.length && deliveryEmphasis(line, punctuation)
    if (emphasis && neighbor && repeatsDelivery(neighbor, emphasis)) {
      const end = piece.end + (/[？?]/u.test(source.charAt(piece.end)) ? 1 : 0)
      const combined = source.slice(lastStart, end).trim()
      if (emphasis.question) notes.push(questionDelivery(neighbor, combined))
      else citeDelivery(neighbor, combined)
      lastEnd = piece.end
      conditionStart = undefined
      continue
    }
    const asksChannel = !piece.reply && !piece.response && asksAboutDelivery(line, punctuation)
    // Let adjacent withdrawals keep their existing link to the original task.
    const asksRequirement = !piece.reply && !piece.response && asksIfRequired(line, punctuation)
      && !(neighbor && isBackground(text))
    if (wording?.question || asksChannel || asksRequirement || emphasis && emphasis.question) {
      const end = piece.end + (/[？?]/u.test(source.charAt(piece.end)) ? 1 : 0)
      notes.push({ field: '提交要求', quote: source.slice(piece.start, end).trim(),
        message: asksChannel ? '通知在询问交件要求，请核对是否需要按该渠道提交。' : '通知在询问办理要求，请核对是否需要办理及其时间。' })
      conditionStart = undefined
      priorDate = undefined
      continue
    }
    const revised = previousDates.length && piece.subjectText && allTimes[0]?.hasDate && !provisional
    const handoffDates = revised ? [allTimes[0]] : active
    const prepared = neighbor && !actor.reset && !inline && !provisional && (!previousDates.length || revised)
      && conditionStart === undefined && !stage?.audience && actor.role !== 'restricted'
      ? preparedDelivery(neighbor, text, body, handoffDates, punctuation, channel?.name) : undefined
    if (prepared === null) {
      notes.push({ field: '提交要求', quote: source.slice(lastStart, piece.end).trim(),
        message: '通知提到了交件前的准备，请核对交件人和实际要求。' })
      conditionStart = undefined
      priorDate = undefined
      continue
    }
    if (!prepared && (isBackground(text) || withdrawnEndorsement(text))) {
      if (previous && /^[，,]$/u.test(piece.breakBefore) && lastEnd === piece.start - piece.breakBefore.length) {
        const end = piece.end + (/^[？?]$/u.test(source[piece.end]) ? 1 : 0)
        const linked = carriedMeetings.get(previous)
        const meeting = linked ?? (carrying?.task === previous ? carrying.event : undefined)
        // The form group can distinguish the two hand-ins and their
        // common prerequisite. Do not remove the last action prematurely.
        const note = !formSteps.parallelWaiver(previous)
          && withdrawal(items.slice(sentenceAt), text, active, source.slice(sentenceStart, end).trim(), removed, meeting, !!linked)
        if (meeting && removed.has(meeting)) priorDate = undefined
        if (note) notes.push(note)
      }
      conditionStart = undefined
      continue
    }
    const step = deliveryStep && !removed.has(previous) && previous.stage === stage
      && lastEnd === piece.start - piece.breakBefore.length && /^[，,]$/u.test(piece.breakBefore)
      && piece.end - lastStart <= 450 ? previous : undefined
    if (step && !provisional && !route.review && conditionStart === undefined && formSteps.revise(step, piece, times, channel)) {
      lastEnd = piece.end
      priorDate = step.times[0]?.normalizedValue?.slice(0, 10)
      continue
    }
    const parallel = channel && previous && !actor.reset && !removed.has(previous) && previous.stage === stage
      && !inline && !provisional && !previousDates.length && !piece.delivery && conditionStart === undefined
      && !stage?.audience && actor.role !== 'restricted' && !formSteps.isParallel(previous)
      && lastEnd === piece.start - piece.breakBefore.length && piece.end - lastStart <= 450
      ? parallelHandIn(previous, text, piece.breakBefore, channel.name, active) : undefined
    const routed = parallel !== undefined ? parallel : channel && extraDelivery(withoutTimes(body, allTimes), neighbor)
    if (routed === null) {
      notes.push({ field: '提交要求', quote: line, message: '通知要求另交一份，请核对要交的材料和渠道。' })
      conditionStart = undefined
      continue
    }
    const requirementOwner = neighbor ?? step
    if (!active.length && !piece.delivery && requirementOwner && canRoute(requirementOwner)
      && (/[？?]/u.test(punctuation) || /[吗么呢]$/u.test(line))
      && /格式|命名|文件名|(?:必须|另|须|需|随表|并|请)附|附上/u.test(line)
      && !/(?:核对|确认|回复|告知|填写|提交|上传)/u.test(line)) {
      const end = piece.end + (/[？?]/u.test(punctuation) ? 1 : 0)
      notes.push({ field: '提交要求', quote: source.slice(conditionStart ?? piece.start, end).trim(),
        message: '这里在询问材料要求，请核对后再决定是否采用。' })
      conditionStart = undefined
      continue
    }
    if (!active.length && !piece.delivery && requirementOwner && conditionStart === undefined && !/[？?]/u.test(punctuation)
      && adjacentRequirement(requirementOwner, line)) {
      lastEnd = piece.end
      requirementOwner.quote = source.slice(lastStart, piece.end).trim()
      continue
    }
    if (!active.length && !piece.delivery && fields.collect(line, piece.start, piece.end, source, conditionStart,
      actor.role === 'restricted', actor.roleQuote, previous)) {
      conditionStart = undefined
      continue
    }
    if (!active.length && previous && !fields.nearby(previous)
      && /^(?:另附|须附|需附|附上|(?:格式|命名格式|文件名|命名)[：:])/u.test(line)) {
      unresolved.push(line)
      continue
    }
    const application = applicationAt(source, piece, text, active, materialList, artifact)
    if (application === null) {
      pending = []
      procedure = undefined
      conditionStart = undefined
      continue
    }
    if (application) {
      procedure = application
      pending = application.materials
    }
    const subject = text.match(/^([^：:、]{1,32}(?:复核|备案|认证|核验|登记))所需材料/u)?.[1]
    if (subject) {
      procedure = { subject, start: piece.start }
      pending = materialList(text, line)
      continue
    }
    // A premise such as "如已报名" describes applicability, not a new registration.
    const audience = /^(?:已|未|使用|参与|参加|申请|进入|入选|入围|涉及|符合|需要|获得|选用|换过|更换|有).{1,32}的(?:同学|学生|团队|队伍|申请人)$/u.test(text)
    const addressed = candidateAudience(text)
    if ((audience || (addressed && /(?:候选人|入围选手|获奖者|入选者)(?:请?注意|看这里)?$/u.test(text))) && !active.length) {
      conditionStart = piece.start
      continue
    }
    if (conditionStart === undefined && !active.length && conditionPattern.test(text) && isPremise(text)) {
      conditionStart = piece.start
      continue
    }
    const ordered = !actor.reset && conditionStart === undefined && previous?.kind === 'task' && !removed.has(previous)
      && lastEnd === piece.start - piece.breakBefore.length && orderedAfter(piece.breakBefore, text)
    const quoteStart = conditionStart ?? piece.contextStart ?? (ordered ? lastStart : piece.start)
    const quote = source.slice(quoteStart, piece.end).trim()
    if (previous && !hardBreak && /^(?:任选|二选一|任选其一|三选一)/u.test(text)) {
      previous.quote = source.slice(lastStart, piece.end).trim()
      // Only the nearest attachment group is a choice. A form from the
      // preceding clause is still required.
      const last = previous.materials.at(-1)
      const group = previous.materials.filter(m => m.quote === last?.quote)
      if (group.length > 1) {
        for (const material of group) {
          material.choice = material.choice || !material.conditional
          material.conditional = true
        }
      }
      continue
    }
    if (previous?.kind === 'event' && !hardBreak && !previous.times.length && active.length
      && /^(?:在|地点|时间|举行|召开|于|安排|定于|.*(?:举行|召开)$)/u.test(text) && !/提交|上传|确认|回复/u.test(text)) {
      previous.times = active
      const place = text.match(/在(?!举行|召开)(.+?)(?:举行|召开|$)/u)?.[1]
      if (place) bindVenue(previous, place, line)
      previous.quote = source.slice(lastStart, piece.end).trim()
      continue
    }
    const linked = !!piece.linked && lastEnd === piece.start - piece.breakBefore.length
    const joined = !actor.reset && (linked || /并/u.test(piece.breakBefore))
    const permission = (piece.checkAttendance || previous?.kind === 'event' && !hardBreak) && optionalCarry((linked ? piece.breakBefore : '') + line)
    const voluntarySign = optionalEndorsement(text)
    const optional = !!voluntarySign || !!prepared?.optional || !!wording?.optional || permission || voluntaryMaterial(quote) || !!((joined || ordered) && previous?.optional)
    const conditional = !!stage?.audience || !!meeting?.restricted || actor.role === 'restricted' || addressed || !!piece.response || !!piece.checkAttendance || conditionStart !== undefined || conditionPattern.test(text) || !!((joined || ordered) && previous?.conditional)
    const preparations = previous && previous.stage === stage && items.length - sentenceAt <= 4
      ? formPreparations(items.slice(sentenceAt), piece.breakBefore, removed) : undefined
    // Identify the omitted object from the original step. Only the corrected
    // date is active. Check its order against the prerequisite after binding.
    const handoff = route.review && text === route.text && active.length === 1 ? route.handoff : undefined
    const student = studentDelivery(route.text)
    const signed = precedingSignature && precedingSignature.origin === previous && !removed.has(previous)
      && previous.stage === stage && /^[，,]$/u.test(piece.breakBefore) && precedingSignature.end === piece.start - piece.breakBefore.length
      && handoffDates.length === 1 && handoffDates[0].hasDate && !provisional && !voluntarySign
      ? precedingSignature : undefined
    const form = prepared?.step || previous && (preparations || endingFill.test(previous.verb)) && !conditional && (!optional || voluntarySign)
      && (!actor.reset || !!student && actor.role === 'students') && !inline && (!route.review || handoff) && (!previousDates.length || revised)
      && !/[？?]/u.test(source.charAt(piece.end)) && piece.end - lastStart <= 450
      && (signed || lastEnd === piece.start - piece.breakBefore.length
        && (neighbor || preparations || ((joined && !linked) || ordered) && !removed.has(previous)))
      && formHandoff(previous, voluntarySign || handoff || student || text, piece.breakBefore, handoffDates, body, preparations, channel?.name, !!signed)
    // A signature page is a document, and “签字吗” is a question.
    // Neither supplies the missing object of a signing instruction.
    if (!form && /^(?:请|于|在|之?前|本人)*(?:签字|签名)(?:页|照片|图片|样本|扫描件|复印件|原件|吗|呢|么)$/u.test(text)) {
      notes.push({ field: '提交要求', quote: line, message: '请核对是否需要签字或另交签字材料。' })
      conditionStart = undefined
      priorDate = undefined
      continue
    }
    if (form && form.shared && previous) {
      Object.assign(previous, completedForm(form.action.verb, form.action.object, previous.verb))
      if (channel) previous.channel = channel
      citeDelivery(previous, source.slice(lastStart, piece.end).trim())
      formSteps.track(previous, lastStart, piece.end)
      lastEnd = piece.end
      continue
    }
    // A final parenthesis on a joined attachment qualifies the preceding
    // action. A separately timed upload must keep its own action and deadline.
    const joinedAttachment = joined && text.match(/^附(?:上)?(.+?)[（(](?:提交|上传|交付|收件)?(?:窗口|期限|时间|截止)[：:]?(?:前)?[）)]$/u)
    if (joinedAttachment && active.length === 1 && previous?.kind === 'task' && !previous.times.length) {
      previous.quote = source.slice(lastStart, piece.end).trim()
      previous.times = active
      previous.materials.push(...attachments(joinedAttachment[1], previous.quote, conditional || optional, true))
      continue
    }
    const extraFile = requirementOwner && canRoute(requirementOwner) && !/[？?]/u.test(punctuation)
      ? /^(?:并附|请附)(?!件|带|上)(.+)$/u.exec(text) : null
    const attached = extraFile && documentName.exec(extraFile[1])?.[3] === '' ? extraFile : adjunct.exec(text)
    if (attached && !times.length && previous?.kind === 'task' && !/^(?:条件|要求)(?:如下)?$/u.test(attached[1])
      && !/提交|上传|报送|(?:确认|核对|告知|回复).*(?:是否|能否|可否)/u.test(text.slice(0, attached.index))) {
      const scoped = conditionStart !== undefined || conditionPattern.test(text) || voluntaryMaterial(text)
      previous.materials.push(...attachments(attached[1], quote, scoped, true))
      previous.quote = source.slice(lastStart, piece.end).trim()
      conditionStart = undefined
      continue
    }
    // A bare list can qualify an adjacent submission. Never carry it into
    // another sentence, or infer a new action from material names alone.
    if (!times.length && previous?.kind === 'task' && !hardBreak && /^[，,]$/u.test(piece.breakBefore)
      && lastEnd === piece.start - piece.breakBefore.length && (submission.test(previous.verb) || canRoute(previous))
      && !listIntro.test(text) && !conditionPattern.test(text) && conditionStart === undefined) {
      const options = adjacentOptions(text, source, quoteStart, piece.end)
      if (options && !readAction(text, false)) {
        const group = attachments(options.value, options.quote, options.optional, false, 'submission')
        if (group.length > 1 && group.every(m => m.choice || options.optional)) {
          previous.materials.push(...group)
          previous.quote = source.slice(lastStart, piece.end).trim()
          continue
        }
      }
    }
    // A requirement about a previously named form belongs to that form even
    // when an intervening meeting or preparation step is closer in the text.
    if (!active.length && /(?:需要|须|应|必须|需)(?:加盖|盖章|签字|签名)/u.test(text)) {
      const owners = items.flatMap(item => item.materials).filter(m => text.startsWith(m.name))
      if (owners.length === 1) {
        const file = owners[0]
        if (file.quantity || maskFormats(file.quote) !== file.quote) {
          const refs = file.fieldQuotes ??= []
          if (file.format.length >= 10 || refs.length >= 18) { unresolved.push(line); continue }
          refs.push(line)
        } else file.quote = line
        file.format.push(line)
        continue
      }
    }
    const bound = piece.delivery
    const listWithDeadline = active.length && /^(?:[（(](?:前)?截止[)）])?交付(?:内容|物|件)(?:是|为|包括|[：:])/u.test(text)
      ? materialList(text.replace(/^[（(].+?[)）]/u, ''), quote) : []
    const procedureDeadline = !!application || procedure && active.length
      && /^(?:办理(?:期限|截止|时间)(?:之前|前)?|(?:备案|复核|认证|核验|登记)手续(?:应|需|须)?(?:于|在)?(?:前)?(?:办结|办理))$/u.test(text)
      && (!text.includes('手续') || procedure.subject.endsWith(text.split('手续')[0]))
    const pendingDelivery = pending.length && active.length && text.match(/^(?:请|于|前|在|后|关闭)*(交|提交|上传|交付|报送|传上去)(?:截止.*)?$/u)
    const inMeeting = !hardBreak && (previous?.kind === 'event'
      || previous?.kind === 'task' && /^(?:携带|带|带上|出示)$/u.test(previous.verb) && items.length - sentenceAt >= 2 && items.at(-2)?.kind === 'event')
    function resolveAction(): LocalAction | null {
      if (prepared) return prepared.action
      if (form) return form.action
      if (routed) return routed
      if (piece.reply) return piece.reply
      if (piece.response) return piece.response.action
      const delayed = !active.length && pendingEvent(text, source, piece.end, inline?.timing)
      if (delayed) return delayed
      if (bound) return { kind: 'task', verb: bound.verb, object: bound.object, title: bound.verb + bound.object, inferred: bound.inferred }
      if (procedureDeadline && procedure) {
        const verb = text.includes('办结') ? '办结' : '办理'
        return { kind: 'task', verb, object: procedure.subject, title: verb + procedure.subject, inferred: !text.includes('手续') }
      }
      if (listWithDeadline.length) {
        const object = listWithDeadline.map(m => m.name).join('、')
        return { kind: 'task', verb: '交付', object, title: '交付' + object, inferred: true }
      }
      return pendingDelivery
        ? readAction(pendingDelivery[1] + pending.map(m => m.name).join('、'), true)
        : readLinkedAction(text, !!active.length || !!previousDates.length, inMeeting, linked)
    }
    const candidate = (active.length === 1 || previousDates.length ? implicitDeadline(text, !!piece.subjectText || !!previousDates.length) : null) ?? resolveAction()
    const asksDeadline = /[？?]/u.test(source.charAt(piece.end)) || /(?:是否|能否|吗$)/u.test(text)
    let field: ReturnType<typeof materialDeadline>
    if (previous && active.length && !hardBreak && !routed && !bound && !previousDates.length && !piece.subjectText) {
      const adjacent = !!neighbor && !conditional && !optional && !channel && !inline && !asksDeadline
      const copy = adjacent && countedDeadline(previous, source, body, active, documentName, lastStart, piece.end)
      if (copy) field = 'same'
      else if (!candidate || candidate.inferred || writingDeadline(previous, body, active)) {
        field = materialDeadline(previous, body, active, adjacent, documentName)
      }
      if (!field && !candidate && !previous.times.length && (unrelatedDeadline(text, previous)
        || asksDeadline && /截止|期限|最晚/u.test(text))) field = 'review'
    }
    if (field === 'review' || field === 'same') {
      if (field === 'same' && previous) {
        if (!previous.times.length) previous.times = active
        citeDelivery(previous, source.slice(lastStart, piece.end).trim())
        lastEnd = piece.end
      } else {
        const end = piece.end + (/[？?]/u.test(source.charAt(piece.end)) ? 1 : 0)
        const note: WithdrawalNote = { field: '提交要求', quote: source.slice(piece.start, end).trim(),
          message: '请核对日期对应哪份材料，以及是否需要另行提交。' }
        notes.push(note)
        if (previous && !conditional && !optional && !channel && !inline && !asksDeadline) {
          groups.collect(previous, !!neighbor, { start: piece.start, end: piece.end, body, times: active, note })
        }
      }
      conditionStart = undefined
      continue
    }
    const extra = field || routed?.inferred
    const parsedAction = field || candidate
    const assignmentName = parsedAction?.inferred && parsedAction.verb === '提交' && active.length === 1
      ? windowSubject(text) : undefined
    const action = assignmentName && parsedAction
      ? { ...parsedAction, title: parsedAction.verb + assignmentName, object: assignmentName }
      : parsedAction && deliveryAction(parsedAction, channel?.name)
    if (!action) {
      if (active.length === 2 && active[1].isRangeEnd && /^(?:请)?(?:于|在|从)?$/u.test(text)) {
        pendingInterval = { times: active, start: quoteStart }
      } else if (active.length && /^(?:[：:]*|(?:安排|时间|要求|节点|事项)(?:如下)?[：:]?)$/u.test(text)) {
        header = { time: active[0], start: piece.start }
      } else if (active.length && previous && !previous.times.length && !hardBreak
        && (/截止|期限|最晚|备注/u.test(text) || (previous.kind === 'task' && lastEnd === piece.start - piece.breakBefore.length
          && /^[，,]$/u.test(piece.breakBefore) && detachedDeadline(text, active)))) {
        previous.times = /(?:时间|日期)(?:请|需)核对/u.test(text)
          ? active.map(time => ({ ...time, needsConfirmation: true })) : active
        previous.quote = source.slice(lastStart, piece.end).trim()
      } else {
        const list = materialList(text, quote)
        if (previous?.kind === 'task' && list.length && !hardBreak && !/先说|附件说明/u.test(text)) {
          if (!active.length && lastEnd === piece.start - piece.breakBefore.length && /^[，,]$/u.test(piece.breakBefore)
            && piece.end - lastStart <= 500) resolveDeliveryLabel(previous, text, list)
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
    const shared = !meeting && previous?.kind === action.kind && joined && !active.length && previous.times.length === 1
    const eventInterval = action.kind === 'event' && !active.length && !bullet ? interval : undefined
    const selectedTimes = form && form.clock ? [form.clock] : active.length || previousDates.length ? active : header && bullet ? [header.time] : shared ? previous.times : []
    const start = extra || form || parallel ? lastStart : procedureDeadline && procedure ? procedure.start : header && bullet ? header.start : shared || linked || joined && conditional ? lastStart : eventInterval?.start ?? quoteStart
    const item: ScopedAction = {
      ...action, quote: source.slice(start, piece.end).trim(), times: eventInterval?.times ?? selectedTimes,
      ...((route.review || prepared?.review) && canRoute(action) ? { channelReview: line } : {}),
      ...(channel && !prepared?.review && canRoute(action) ? { channel } : {}),
      ...(availability ? { inferred: true } : {}),
      ...(parallel ? { after: previous?.after } : (ordered || form) && previous && action.kind === 'task' ? { after: { quote: previous.quote, title: previous.title } } : {}),
      ...(stage ? { stage } : {}),
      ...(actor.roleQuote || stage?.audience ? { roleQuote: actor.roleQuote ?? stage?.audience } : {}),
      optional: optional || action.kind === 'event' && /^可以?(?:[于在].{0,24}?)?(?:参加|出席)/u.test(text),
      conditional, materials: [], ...(previousDates.length ? { previousDates } : {}),
    }
    if (prepared?.action.inferred) preparedChecks.set(item, '请核对签字或盖章后是否由你交件。')
    if (prepared?.reversed && !previousDates.length) preparedChecks.set(item, '交件截止时间早于填写截止时间，请核对后再选择。')
    if (extra) {
      item.reviewWithdrawal = { deliveryQuote: item.quote }
      notes.push({ field: '提交要求', quote: item.quote,
        message: field ? '通知未重复写明动作，请核对是否需要“' + item.title + '”。'
          : '通知未重复写明材料名称，请核对另交的是否为“' + item.object + '”。' })
    }
    if (!conditional && action.kind === 'event' && selectionSchedule(action.title, actor.role)) {
      item.conditional = true
      unclearAudience = item
    }
    if (item.kind === 'event' && item.location) bindVenue(item, item.location, item.quote)
    if (inline) attachAttribute(item, inline)
    if (action.kind === 'task') {
      const matchesProcedure = !procedure || action.object.includes(procedure.subject)
      item.materials = piece.response || piece.reply ? [] : bound
        ? [{ name: bound.object, quote, conditional: false, format: bound.format, naming: bound.naming }]
        : listWithDeadline.length ? listWithDeadline : matchesProcedure ? pending : []
      if (piece.response?.form) item.materials.push({ name: piece.response.form, quote, conditional: true, format: [] })
      pending = []
      procedure = undefined
      const handoff = submission.test(action.verb) || canRoute(action)
      const question = /^(?:回复|确认|告知|核对)$/u.test(action.verb) && /是否|能否|可否|要不要/u.test(action.object)
      if (!piece.reply && !question && !application && !bound && !listWithDeadline.length && !pendingDelivery && (handoff || artifact.test(action.object))) {
        const carry = (inMeeting || !!piece.checkAttendance) && carriedItems(action)
        const context = extra ? 'submission' : materialContext(action, carry, handoff)
        item.materials.push(...attachments(action.object, extra || form || parallel ? item.quote : quote, false, false, context))
        // Establish the base name before later labels try to bind by name.
        item.materials = countedMaterials(item, source, documentName)
        const format = prepared?.format ?? (form && 'format' in form ? form.format : undefined)
        if (format && item.materials.length === 1) item.materials[0].format.push(format)
        bindMediaRequirements(item, source, start, piece.end, notes)
      }
    }
    const inheritsWindow = previous && !removed.has(previous) && lastEnd === piece.start - piece.breakBefore.length
      && /^[，,]\s*$/u.test(piece.breakBefore) && piece.end - lastStart <= 450
      && suppliesDeliveryTime(previous, item, text)
    carrying = previous?.kind === 'event' && item.kind === 'task' && !item.times.length && carriedItems(item)
      && !removed.has(previous) && lastEnd === piece.start - piece.breakBefore.length
      && (piece.meetingCarry || /^[，,]\s*$/u.test(piece.breakBefore))
      ? { event: previous, task: item, start: lastStart } : undefined
    if (carrying && linkedMeeting(carrying.event, item, line, !!piece.meetingCarry)) {
      carriedMeetings.set(item, carrying.event)
    }
    if (neighbor && !neighbor.times.length && singleDelivery(neighbor) && !neighbor.channel && !neighbor.channelReview
      && !neighbor.reviewWithdrawal && !/[？?]/u.test(source.charAt(piece.end))
      && repeatsDelivery(item, deliveryEmphasis(neighbor.quote))) {
      citeDelivery(item, source.slice(lastStart, piece.end).trim())
      items.pop()
    } else if (inheritsWindow) {
      item.times = previous.times
      item.title = windowTitle(previous.object, item)
      item.quote = source.slice(lastStart, piece.end).trim()
      items.pop()
    } else {
      lastStart = start
    }
    const signature = signed && form && item.materials[0]?.name === signed.origin.object ? signed : undefined
    if (signature) signatures.bind(signature, item, !!student)
    if (form || parallel) formSteps.track(item, start, piece.end, parallel ? previous : undefined, prepared?.word ?? signature?.quote)
    fields.add(item)
    forms.collect(item, sentenceStart, piece)
    deadlines?.add(piece.start, item)
    withdrawals.track(item, sentenceStart)
    items.push(item)
    conditionStart = undefined
    lastEnd = piece.end
  }
  for (const [task, meeting] of carriedMeetings) {
    if (removed.has(meeting)) removed.add(task)
    if (meeting.reviewWithdrawal) task.reviewWithdrawal = meeting.reviewWithdrawal
  }
  const kept = items.filter(item => !removed.has(item))
  deadlines?.bind(kept)
  staged.bind(kept)
  const routed = groups.bindChannels(kept)
  fields.bind(routed)
  routed.forEach(formSteps.checkTail)
  withdrawals.bind(routed)
  signatures.check(preparedChecks)
  skipOptionalEndorsements(routed)
  for (const [item, message] of preparedChecks) {
    if (item.reviewWithdrawal || !routed.includes(item)) continue
    item.reviewWithdrawal = { deliveryQuote: item.quote }
    notes.push({ field: '提交要求', quote: item.quote, message })
  }
  return bindEventContext(source, routed.flatMap(groups.expand).flatMap(forms.expand), readTimes)
}
