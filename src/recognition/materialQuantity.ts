import { canRoute } from './deliveryChannel'
import { writtenTitle } from './localActions'
import { formattedFile, materialDeadline } from './materialDeadline'
import { materialField } from './materialFields'
import type { ScopedAction } from './noticeScope'

const compact = (value: string) => value.replace(/\s+/gu, '')

// Count copies of one named hand-in. An initial “两份报告” can mean two
// different works. An ordinal or a range must not become a copy count.
function copySpec(object: string, documentName: RegExp) {
  const format = formattedFile(object)
  const text = format?.name ?? object
  const mark = /(?:一式)?(100|[1-9]\d?|[一二两三四五六七八九十])份/u.exec(text)
  if (!mark) return
  const before = text.slice(0, mark.index)
  const after = text.slice(mark.index + mark[0].length)
  const raw = !before && mark[0].startsWith('一式') ? after.replace(/^的/u, '')
    : !after ? before : /^(?:（）|\(\))$/u.test(before.slice(-1) + after) ? before.slice(0, -1) : ''
  const suffix = formattedFile(raw)
  const prefix = /^(PDF|DOCX?)格式的?/iu.exec(raw)
  if ([format, suffix, prefix].filter(Boolean).length > 1) return
  const name = suffix?.name ?? raw.slice(prefix?.[0].length ?? 0)
  if (!/^[\p{Script=Han}A-Za-z0-9]{2,36}$/u.test(name)
    || /[和及与或各每并]|是否|任选|可选|格式|电子版/u.test(name) || documentName.exec(name)?.[3] !== '') return
  const quantity = Number(mark[1]) || '零一二三四五六七八九十'.indexOf(mark[1].replace('两', '二'))
  return { name, quantity, extension: format?.extension ?? suffix?.extension ?? prefix?.[1].toUpperCase() }
}

export function countedMaterials(action: ScopedAction, source: string, documentName: RegExp): ScopedAction['materials'] {
  const files = action.materials
  const [file] = files
  if (action.inferred || action.conditional || action.optional || action.reviewWithdrawal
    || !canRoute(action) || files.length > 1 || file?.conditional || file?.choice
    || action.channelReview || action.previousDates?.length || !source.includes('份')) return files
  const quote = file?.quote ?? action.quote
  const start = source.indexOf(quote)
  if (start < 0 || quote.length > 450 || source.indexOf(quote, start + 1) >= 0) return files
  const rest = source.slice(start + quote.length)
  const extra = /^[，,][ \t]*一式[ \t]*[一二两三四五六七八九十\d]+[ \t]*份(?=[ \t]*(?:[。！!；;\r\n]|[，,][ \t]*(?:以上|上述)|$))/u.exec(rest)?.[0] ?? ''
  const object = compact(action.object)
  const spec = copySpec(object + compact(extra.slice(1)), documentName)
  // An additional number can be a correction. Keep the original wording
  // whenever the source does not establish a single, uncontested count.
  if (!spec || quote.length + extra.length > 500 || !compact(quote).includes(object) || compact(source).match(/[\d一二两三四五六七八九十百]份/gu)?.length !== 1
    || /^[？?]|^[，,][^。；;！？!?\r\n]*(?:改为|更正|电子版|纸质版)/u.test(rest)) return files
  // A trailing count can obscure an otherwise exact written-work suffix.
  // Never substitute a different object for an attached material.
  if (file ? !compact(file.name).includes(spec.name) : writtenTitle(spec.name) !== spec.name) return files
  return [{
    ...file, name: spec.name, quantity: spec.quantity, quote: quote + extra, conditional: false,
    format: file?.format ?? (spec.extension ? [spec.extension] : []),
  }]
}

// Resolve the same copy count before a deadline can create a second action.
// Use the ordinary named-deadline guards and never borrow a different label.
export function countedDeadline(
  previous: ScopedAction, source: string, body: string, times: ScopedAction['times'], documentName: RegExp,
  start: number, end: number,
) {
  const [file] = previous.materials
  if (!file?.quantity || previous.times.length || previous.materials.length !== 1 || previous.reviewWithdrawal
    || !/^(?:$|[。！!；;\r\n])$/u.test(source.charAt(end))) return
  const other = source.slice(0, start) + '。' + source.slice(end)
  for (const clause of other.split(/[。，,；;！？!?\r\n]/u)) {
    if (!clause.includes(file.name)) continue
    const field = materialField(clause.trim())
    if (field?.subject !== file.name || field.kind !== 'naming' && field.kind !== 'format') return
  }
  const owner = { ...previous, object: file.name, materials: [file] }
  if (materialDeadline(owner, body, times, true, documentName) === 'same') return file
}
