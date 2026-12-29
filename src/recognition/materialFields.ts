import { canRoute, labeledRoute } from './deliveryChannel'
import { conditionPattern, optionalPattern } from './localActions'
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
const attached = /^(.{1,40}?)(?:必须附|须附|需附|另附|一并附|附带)(?:上)?(.+)$/u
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
  const fields: (Field & { group: number; conditional: boolean; end: number })[] = []
  let group = 0

  function collect(line: string, start: number, end: number, source: string, condition?: number) {
    const prior = fields.at(-1)
    if (prior?.kind === 'list' && prior.group === group && /^[，,]$/u.test(source.slice(prior.end, start))
      && /^(?:二选一|三选一|任选其一|任选一项|任选一种)$/u.test(line)) {
      prior.value += line
      prior.quote += source.slice(prior.end, end)
      return true
    }
    const field = materialField(line)
    if (!field) return false
    const quote = condition === undefined ? line : source.slice(condition, end).trim()
    if (condition !== undefined && field.kind !== 'list') unresolved.push(quote)
    else fields.push({ ...field, quote, group, conditional: condition !== undefined, end })
    return true
  }
  function bind(items: ScopedAction[]) {
    // Identify lists before decorating individual files inside those lists.
    for (const field of [...fields.filter(f => f.kind === 'list'), ...fields.filter(f => f.kind !== 'list')]) {
      const { kind, subject, value, quote } = field
      const matches = items.filter(item => groups.get(item) === field.group && item.kind === 'task'
        && (item.object === subject || item.materials.some(m => m.name === subject)))
      if (matches.length !== 1) { unresolved.push(quote); continue }
      const owner = matches[0]
      const files = owner.materials.filter(m => m.name === subject)
      if (kind === 'list') {
        const optional = voluntaryMaterial(value)
        const extra = make(value, quote, field.conditional || optional, true)
        if (!extra.length) unresolved.push(quote)
        else owner.materials.push(...extra)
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
        if (!recordRequirement(files[0], kind, value, quote)) unresolved.push(quote)
      } else unresolved.push(quote)
    }
  }

  return { collect, bind, split: () => { group++ }, add: (item: ScopedAction) => groups.set(item, group),
    nearby: (item: ScopedAction) => groups.get(item) === group }
}
