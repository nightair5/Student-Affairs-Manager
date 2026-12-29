import { materialField } from './materialFields'
import { roleHeading } from './noticeActor'

interface Piece {
  start: number
  end: number
  text: string
  breakBefore: string
}

export type NoticeStage = { title: string; audience?: string }
const heading = /^\s*(?:[^：:]{1,28}(?:安排|流程|通知)[：:]\s*)?((?:[一二三四五六七八九十\d]+[、.．]|[（(][一二三四五六七八九十\d]+[）)])\s*)?(【)?(第[一二三四五六七八九十\d]{1,3}阶段|(?:初赛|复赛|预赛|决赛|半决赛|初审|复审|终审|报名|选题|开题|中期检查|答辩|结题|结项|验收)(?:阶段|环节)?)([（(]([^（）()]{1,20})[）)])?(】)?\s*([：:]?)\s*/u
const directive = /答辩|面试|陈述|提交|递交|报送|上传|填写|打印|下载|核对|确认|申请|参加|出席|完成|拍摄|撰写|制作|领取|发送|交付|准备|回复|签到|携带|上交|报名表/u
const listItem = /^\s*(?:[-*•]|\d+[、.．]|[（(][一二三四五六七八九十\d]+[）)])/u
function readStage(text: string) {
  const match = heading.exec(text)
  if (!match || !!match[2] !== !!match[6]) return
  const [, ordinal, bracket, name, suffix, detail, , colon] = match
  const audience = detail && roleHeading(detail) === 'restricted' ? detail : undefined
  if (suffix && !audience && (!name.startsWith('第') || /[年月日点\d]|时间|待定/u.test(detail))) return
  const title = suffix && !audience ? name + suffix : name
  const body = text.slice(match[0].length)
  const marked = ordinal || bracket || colon || /阶段|环节/u.test(name)
  if (!body && !marked) return
  // A date-only “报名：4月5日截止” is a real registration deadline.
  if (body && (!directive.test(body) || !marked && (!/赛$/u.test(name)
    || !/^(?:\d|请|于|入围|晋级|全体|须)/u.test(body)))) return
  return { stage: { title, audience }, offset: match[0].length, body }
}

/** Trim heading syntax for action parsing while preserving original offsets.
 * Standalone headings govern the next paragraph/list. Inline labels end with
 * their sentence, so they cannot reclassify the next independent notice. */
export function stageClauses(source: Piece[]) {
  const pieces: Piece[] = []
  const spans: Array<{ start: number; end: number; stage: NoticeStage }> = []
  let current: NoticeStage | undefined
  let separate = false
  let first = false
  for (const piece of source) {
    const found = readStage(piece.text)
    if (found) {
      current = found.stage
      separate = !found.body
      first = separate
      if (separate) continue
    } else if (current) {
      const blank = /\n\s*\n/u.test(piece.breakBefore)
      const boundary = /[。！？!?\r\n；;]/u.test(piece.breakBefore)
      const continued = separate && (listItem.test(piece.text) || materialField(piece.text.trim())
        || /[\r\n]/u.test(piece.breakBefore) && directive.test(piece.text) && !/[：:](?!\d)/u.test(piece.text))
      if (blank || boundary && !first && !continued
        || /^\s*(?:另行通知|其他事项|另一(?:条|个)通知|注意事项|补充说明)[：:]/u.test(piece.text)) current = undefined
      first = false
    }
    const start = piece.start + (found?.offset ?? 0)
    if (current) spans.push({ start, end: piece.end, stage: current })
    pieces.push(found ? { ...piece, start, text: found.body } : piece)
  }
  let cursor = 0
  function at(start: number) {
    while (cursor < spans.length && spans[cursor].end <= start) cursor++
    const span = spans[cursor]
    return span && span.start <= start ? span.stage : undefined
  }
  return { pieces, at }
}
