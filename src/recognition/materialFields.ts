import { isFormPreparation, isOptionalEndorsement } from './formEndorsement'
import { canRoute, labeledRoute } from './deliveryChannel'
import { conditionPattern, namedForm, optionalPattern } from './localActions'
import { roleHeading } from './noticeActor'
import { voluntaryMaterial } from './materialGroups'
import type { ScopedAction } from './noticeScope'

type Attachment = ScopedAction['materials'][number]
type MakeAttachments = (names: string, quote: string, conditional: boolean, explicit: boolean) => Attachment[]
interface Field {
  kind: 'list' | 'route' | 'format' | 'naming'
  subject: string
  value: string
  quote: string
}

const route = /^(.{1,40}?)((?:提交|递交|报送|上传)(?:渠道|地点|方式|地址|平台).+)$/u
const spec = /^(.{1,40}?)(?:的)?(文件命名格式|命名格式|文件名|命名|文件格式|格式)(?:[：:]|为)\s*(.{1,120})$/u
const attached = /^(.{1,40}?)(?:必须附|须附|需附|另附|一并附|附带)(?:上(?!学期|学年))?(.+)$/u
const list = /^(.{1,36}?材料)清单[：:]\s*(.+)$/u
const directive = /(?<!申)请|务必|提交|上传|填写|打印|下载|交付|递交|报送|制作|撰写|携带|出示|领取|发送|上交|补交|参加|核对|确认|是否|(?:同学|学生|团队)还|需要|通知|示例|模板|参考|联系方式|[：:]/u

export function materialField(quote: string): Field | undefined {
  const match = list.exec(quote) ?? attached.exec(quote) ?? spec.exec(quote) ?? route.exec(quote)
  if (!match) return
  const subject = match[1].trim()
  if (!subject || subject.includes('、') || directive.test(subject) || conditionPattern.test(quote) || optionalPattern.test(subject)
    || /^(?:另|并|同时|还|应|必须|须|需|随表|一并|所需材料|附件材料)$/u.test(subject)) return
  if (match[3]) return { kind: /名/u.test(match[2]) ? 'naming' : 'format', subject, value: match[3], quote }
  const value = match[2].trim()
  if (labeledRoute(value)) return { kind: 'route', subject, value, quote }
  if (!value || directive.test(value) || route.test(quote)) return
  return { kind: 'list', subject, value, quote }
}

// Read the qualifier immediately before an attachment predicate. Applying
// these words to a whole task would also demote the required submission.
const waived = /不建议|不再|不必|不得|不需(?:要)?|不可以?|不允许|无需|无须|请勿|禁止/u.source
const optional = /不强制|可以?不|建议|酌情|可以?(?:选择)?/u.source
const required = /必须|需要|应当/u.source
const qualifier = '(?<waived>' + waived + ')|(?<optional>' + optional + ')|' + required
const beforeForm = new RegExp('(?:' + qualifier + ')$', 'u')
const qualified = new RegExp('^(?<owner>.{0,40}?)(?:' + qualifier
  + ')(?:另|一并)?附(?!件|条件|属|近|录|注)(?:上(?!学期|学年)|带)?(?<value>.+)$', 'u')
const withForm = new RegExp('^(?:' + qualifier + ')随.{1,30}附', 'u')

export function startsEnclosure(line: string) {
  return withForm.test(line) || !!qualifiedEnclosure(line)
}

function qualifiedEnclosure(line: string) {
  const match = qualified.exec(line)?.groups
  if (!match) return
  const subject = match.owner.replace(/^(?:请|还|同时|也|并)+$/u, '').trim()
  const value = match.value.trim()
  if (subject && !namedForm(subject) || !value || /(?:上传|另行提交|另交|递交|报送|填写)/u.test(value)) return
  return { kind: 'list' as const, subject, value, waived: !!match.waived, conditional: !!match.optional }
}

// “随表附” names the owner by document type, not by proximity. Defer
// resolution until we can see all forms, including later instructions.
function formEnclosure(line: string) {
  const match = /随([\p{Script=Han}A-Za-z0-9]{1,30}?)(?:一并)?附(?:上(?!学期|学年)|带)?(.*)$/u.exec(line)
  if (!match || match[1] !== '表' && !namedForm(match[1])) return
  const prefix = line.slice(0, match.index)
  const value = match[2].trim()
  if (/(?:上传|提交|报送|填写|打印|交到|核对|回复|告知|确认)/u.test(prefix)
    || /(?:提交|上传|递交|报送|打印|核对|填写)/u.test(value)) return
  const marker = beforeForm.exec(prefix)
  if (marker?.groups?.waived) return 'ignore'
  const actor = prefix.slice(0, marker?.index).replace(/^(?:请)?由/u, '').replace(/(?:负责|统一|将|应|需|须|还要)+$/u, '')
  if (roleHeading(actor) === 'staff' || /已(?:经)?$/u.test(prefix) && !conditionPattern.test(line)) return 'ignore'
  if (actor === '班长' || !value || /^(?:件|条件|要求|注|属)/u.test(value)) return 'review'
  const conditional = !!marker?.groups?.optional || conditionPattern.test(line) || voluntaryMaterial(prefix)
  return { kind: 'list' as const, subject: match[1], value, conditional }
}

export function belongsWithForm(quote: string, name: string) {
  const match = formEnclosure(quote)
  return typeof match === 'object' && (match.subject === name || match.subject === '表' && namedForm(name))
}

function enclosureOwner(items: ScopedAction[], subject: string) {
  const candidates = items.filter(item => canRoute(item) || /^(?:填写|填报)$/u.test(item.verb))
    .flatMap(item => item.materials.filter(m => !m.choice && !m.conditional && item.object.includes(m.name)
      && (subject === '表' ? namedForm(m.name) : m.name === subject)).map(file => ({ item, file })))
  if (new Set(candidates.map(c => c.file.name)).size !== 1) return []
  const deliveries = candidates.filter(c => canRoute(c.item))
  return (deliveries.length ? deliveries : candidates).map(c => c.item)
}

// A repeated document name is unambiguous only along one explicit
// fill → preparation → submit chain. Separate hand-ins must stay unresolved.
function namedOwners(items: ScopedAction[], subject: string) {
  const matches = items.filter(item => item.object === subject || item.materials.some(m => m.name === subject))
  const last = matches.at(-1)
  if (matches.length < 2 || !last || !canRoute(last) || !namedForm(subject)
    || !/^(?:填写|填报)$/u.test(matches[0].verb)
    || matches.length > 5 || matches.slice(1, -1).some(step => !isFormPreparation(step.verb))) return matches
  for (const [i, step] of matches.entries()) {
    if (step.object !== subject || step.optional && !isOptionalEndorsement(step) || step.conditional || step.inferred || step.reviewWithdrawal
      || step.stage !== last.stage || step.roleQuote !== last.roleQuote) return matches
    if (i && (step.after?.title !== matches[i - 1].title || step.after.quote !== matches[i - 1].quote
      || items[items.indexOf(step) - 1] !== matches[i - 1])) return matches
  }
  return [last]
}

function recordRequirement(file: Attachment, kind: 'format' | 'naming', value: string, quote: string) {
  const target = kind === 'naming' ? file.naming ??= [] : file.format
  const evidence = file.fieldQuotes ??= []
  if (target.length >= 10 || evidence.length >= 18) return false
  if (!target.includes(value)) target.push(value)
  if (!evidence.includes(quote)) evidence.push(quote)
  return true
}

// An unlabelled field can decorate only the sole document immediately before
// it. Keep the original value and the entire clause for later source review.
export function adjacentRequirement(item: ScopedAction, quote: string) {
  if (!canRoute(item) || item.materials.length !== 1 || item.inferred || item.reviewWithdrawal) return false
  const [file] = item.materials
  if (file.choice || file.conditional || !item.object.includes(file.name)) return false
  const match = /^(文件命名格式|命名格式|文件名|命名|文件格式|格式)(?:[：:]|为)\s*(.{1,80})$/u.exec(quote)
  const value = match?.[2].trim() ?? (/^(?:必须|须|应|需)为(?:PDF|DOCX?|PPTX?|ZIP|JPE?G|PNG)格式$/iu.test(quote) ? quote : '')
  if (!value || directive.test(value) || /(?:是否|无需|改为|取消|另行|待定|不再|吗$|么$)/u.test(value)) return false
  return recordRequirement(file, match && match[1].includes('名') ? 'naming' : 'format', value, quote)
}

// Collect fields independently of action order. A paragraph or stage break
// closes both directions of the lookup, including numbered items after a blank.
export function materialFields(make: MakeAttachments, unresolved: string[]) {
  const groups = new Map<ScopedAction, number>()
  const fields: (Field & { group: number; conditional: boolean; start: number; end: number; prefix?: string; direct?: ScopedAction })[] = []
  let group = 0

  function collect(line: string, start: number, end: number, source: string, condition?: number, restricted = false, role?: string, previous?: ScopedAction) {
    const prior = fields.at(-1)
    if (prior?.kind === 'list' && prior.group === group && /^[，,]$/u.test(source.slice(prior.end, start))
      && /^(?:二选一|三选一|任选其一|任选一项|任选一种)$/u.test(line)) {
      prior.value += line
      prior.quote += source.slice(prior.end, end)
      prior.end = end
      return true
    }
    const enclosure = formEnclosure(line)
    if (enclosure === 'ignore') return true
    if (enclosure === 'review') { unresolved.push(line); return true }
    if (enclosure && restricted && role && condition === undefined) {
      const cursor = source.lastIndexOf(role, start)
      if (cursor >= 0 && start - cursor < 120 && /^[，,：:\s]*$/u.test(source.slice(cursor + role.length, start))) {
        condition = cursor
      }
    }
    const request = enclosure ? undefined : qualifiedEnclosure(line)
    if (request?.waived) return true
    const instruction = enclosure ?? request
    const field = instruction ?? materialField(line)
    if (!field) return false
    const quote = condition === undefined ? line : source.slice(condition, end).trim()
    if (/[？?]/u.test(source.charAt(end)) || /是否|能否|可否|[吗么呢]$/u.test(line)) {
      unresolved.push(quote + (/[？?]/u.test(source.charAt(end)) ? source.charAt(end) : ''))
      return true
    }
    const from = condition ?? start
    const before = from + Math.max(0, source.slice(from, end).search(/\S/u))
    const prefix = enclosure ? source.slice(Math.max(0, before - 450), before) : undefined
    const direct = request && !request.subject && previous && canRoute(previous) ? previous : undefined
    if (condition !== undefined && field.kind !== 'list') unresolved.push(quote)
    else fields.push({ ...field, quote, group, start: before, end, prefix, direct,
      conditional: condition !== undefined || !!instruction && (restricted || instruction.conditional) })
    return true
  }
  function bind(items: ScopedAction[]) {
    // Identify lists before decorating individual files inside those lists.
    for (const field of [...fields.filter(f => f.kind === 'list'), ...fields.filter(f => f.kind !== 'list')]) {
      const { kind, subject, value, quote } = field
      const nearby = items.filter(item => groups.get(item) === field.group && item.kind === 'task')
      const matches = field.prefix !== undefined ? enclosureOwner(nearby, subject)
        : subject ? namedOwners(nearby, subject) : nearby.filter(item => item === field.direct)
      if (matches.length !== 1) { unresolved.push(quote); continue }
      const owner = matches[0]
      let attachedFiles: Attachment[] | undefined
      const files = owner.materials.filter(m => m.name === subject)
      if (kind === 'list') {
        const optional = voluntaryMaterial(value)
        const extra = make(value, quote, field.conditional || optional, true)
        if (!extra.length) { unresolved.push(quote); continue }
        attachedFiles = extra
        owner.materials.push(...extra)
        // Only extend the task excerpt across punctuation. When another
        // task intervenes, use the attachment’s separate evidence instead.
        const prefix = field.prefix
        if (prefix && !items.some(item => item.after?.quote === owner.quote)) {
          const leading = prefix.replace(/[，,。；; \t\r\n]+$/u, '')
          if (leading.endsWith(owner.quote) && owner.quote.length + prefix.length - leading.length + quote.length <= 450) {
            owner.quote += prefix.slice(leading.length) + quote
          }
        }
      } else if (kind === 'route' && canRoute(owner) && (owner.object === subject || files.length === 1)) {
        const taskWide = owner.object === subject
        const current = taskWide ? owner.channel : files[0].channel ?? owner.channel
        const name = labeledRoute(value, current)?.name
        if (!name || (taskWide ? owner.channelReview : files[0].channel === null)) {
          if (taskWide) owner.channel = undefined
          else files[0].channel = null
          owner.channelReview = quote
        } else if (taskWide) owner.channel = { name, quote }
        else files[0].channel = { name, quote }
      } else if ((kind === 'format' || kind === 'naming') && files.length === 1) {
        if (!recordRequirement(files[0], kind, value, quote)) { unresolved.push(quote); continue }
      } else { unresolved.push(quote); continue }
      const spans = owner.attributedFields ??= []
      spans.push({ start: field.start, end: field.end, files: attachedFiles })
    }
  }

  return { collect, bind, split: () => { group++ }, add: (item: ScopedAction) => groups.set(item, group),
    nearby: (item: ScopedAction) => groups.get(item) === group }
}
