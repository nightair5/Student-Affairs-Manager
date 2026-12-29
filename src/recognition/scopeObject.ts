import { conditionPattern, isBackground, optionalPattern, readAction } from './localActions'

interface Clause {
  start: number
  end: number
  text: string
  breakBefore: string
}

interface Delivery {
  verb: string
  object: string
  format: string[]
  naming: string[]
  inferred?: boolean
}

type BoundClause = Clause & { delivery?: Delivery }
type ReadTimes = (text: string) => Array<{ start: number; end: number }>

const boundary = /[；;。！!？?\r\n]/u
const artifact = /报告|图表|海报|论文|文稿|方案|摘要|简历|申请表|报名表|登记表|作品|视频|录音|照片|文件|文档|作业|材料|压缩包|幻灯片|PPT/giu
const nonNominal = /[和及或与加将由须需应要请才若凡后仅能可不的]/u
const reference = /附件|参考|模[板版]|[示样范]例|样[本稿张式]|范本|格式|往年|去年|上届|说明|见例/u
const thirdParty = /学校|学院|班长|组委会|教务处|老师|导师|辅导员|系统|负责人?|他人/u
const specification = /^([\p{Script=Han}A-Za-z0-9]{2,20}?)(?:必须|应当|应|需|须|要)(?:采用|使用|用|为)?((?:A[0-5])?(?:横版|竖版)?(?:PDF|DOCX?|PPTX?|PNG|JPE?G|ZIP|MP4|MP3)?)(?:格式)?$/iu
const namingRule = /^(?:并)?(?:按|文件名(?:为|写)?|名字写|命名为)[“「‘"]([^”」’"\r\n]{1,70})[”」’"](?:命名)?$/u

function singleObject(object: string) {
  const nouns = object.match(artifact)
  if (nouns?.length !== 1 || !object.endsWith(nouns[0]) || /^(?:文件|材料)$/u.test(object)) return null
  const modifier = object.slice(0, -nouns[0].length)
  if (nonNominal.test(modifier) || reference.test(modifier) || thirdParty.test(modifier)
    || isBackground(object) || conditionPattern.test(object) || optionalPattern.test(object) || readAction(object, false)) return null
  return object
}

function formatSubject(text: string) {
  const parsed = specification.exec(text.replace(/\s+/gu, ''))
  if (!parsed || !parsed[2]) return null
  const [, object, spec] = parsed
  if (!singleObject(object)) return null
  const format = spec.match(/A[0-5]|横版|竖版|[A-Za-z]+\d*/gu)
  return format ? { object, format } : null
}

function deliveryVerb(piece: Clause, times: ReadTimes) {
  if (boundary.test(piece.breakBefore)) return null
  const found = times(piece.text)
  if (found.length !== 1) return null
  const time = found[0]
  const before = piece.text.slice(0, time.start).replace(/\s+/gu, '')
  const after = piece.text.slice(time.end).replace(/\s+/gu, '')
  if (!/^(?:并)?(?:请|须|应|需|务必)?(?:最晚|最迟)?(?:于|在)?$/u.test(before)) return null
  const verb = /^(?:之)?前(上传|提交|递交|报送|发送|交付|上交|补交|交|传上去)$/u.exec(after)?.[1]
  return verb === '传上去' ? '传' : verb
}

// A closing portal supplies a boundary, not a direct instruction. The noun
// after the list of specifications must be unique and the delivery stays opt-in.
function portalClosure(first: Clause, terminal: Clause, times: ReadTimes): Delivery | null {
  if (!/^[；;，,]$/u.test(terminal.breakBefore)) return null
  const match = /^(.{1,100}?)(?:是|为)(.{2,20}?)的?(?:规格|格式要求)$/u.exec(first.text.trim())
  if (!match || !singleObject(match[2])) return null
  const format: string[] = []
  const naming: string[] = []
  for (const token of match[1].split('、')) {
    const name = namingRule.exec(token.trim())
    if (name) { naming.push(name[1]); continue }
    const parts = token.match(/A[0-5]|横版|竖版|PDF|DOCX?|PPTX?|PNG|JPE?G|ZIP|MP4|MP3/giu)
    if (!parts || parts.join('') !== token.trim()) return null
    format.push(...parts)
  }
  if (!format.length || format.length > 10 || naming.length > 1) return null
  const found = times(terminal.text)
  if (found.length !== 1 || terminal.text.slice(0, found[0].start).trim()) return null
  const verb = /^(?:之)?后(?:停止|关闭)(上传|提交|报送)(?:通道|入口|窗口)?$/u.exec(terminal.text.slice(found[0].end).trim())?.[1]
  return verb ? { verb, object: match[2], format, naming, inferred: true } : null
}

/** Collapse only an uninterrupted format statement, optional quoted filename
 * and dated imperative. Keep the final clause's original text for time offsets
 * and the whole span for verifiable evidence. Never queue a guessed material. */
export function bindFormatObjects(pieces: Clause[], times: ReadTimes): BoundClause[] {
  const result: BoundClause[] = []
  for (let i = 0; i < pieces.length; i++) {
    const first = pieces[i]
    const atStart = i === 0 || boundary.test(first.breakBefore)
    const nextClause = pieces[i + 1]
    if (atStart && nextClause && /规格|格式要求/u.test(first.text)) {
      const delivery = portalClosure(first, nextClause, times)
      if (delivery) {
        result.push({ ...nextClause, start: first.start, breakBefore: first.breakBefore, delivery })
        i++
        continue
      }
    }
    const subject = atStart && formatSubject(first.text)
    if (subject && pieces[i + 1]) {
      const next = pieces[i + 1]
      const label = next.text.trim()
      const filename = !boundary.test(next.breakBefore) && (!/^(?:并)?按/u.test(label) || label.endsWith('命名'))
        && namingRule.exec(label)?.[1]
      const last = i + (filename ? 2 : 1)
      const terminal = pieces[last]
      const verb = terminal && deliveryVerb(terminal, times)
      const closed = !pieces[last + 1] || boundary.test(pieces[last + 1].breakBefore)
      if (verb && closed && terminal.end - first.start <= 500) {
        result.push({
          ...terminal, start: first.start, breakBefore: first.breakBefore,
          delivery: { ...subject, verb, naming: filename ? [filename] : [] },
        })
        i = last
        continue
      }
    }
    result.push(first)
  }
  return result
}
