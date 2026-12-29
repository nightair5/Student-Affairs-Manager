import { FileText } from 'lucide-react'
import { useEffect, useRef } from 'react'

export type ReviewLocation = { quote: string; origin?: HTMLButtonElement }

export function ReviewSource({ text, location, onReturn }: {
  text: string; location?: ReviewLocation; onReturn: () => void
}) {
  const detail = useRef<HTMLDetailsElement>(null)
  const mark = useRef<HTMLElement>(null)
  const quote = location?.quote ?? ''
  const index = quote ? text.indexOf(quote) : -1
  useEffect(() => {
    if (!location || !detail.current) return
    detail.current.open = true
    if (!location.origin || !mark.current) return
    mark.current.focus({ preventScroll: true })
    mark.current.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, [location])
  return <details className="source-details" open ref={detail}>
    <summary><FileText size={16} />原始通知与定位依据</summary>
    <p>{index >= 0 ? <>
      {text.slice(0, index)}<mark ref={mark} tabIndex={-1}>{quote}</mark>
      {text.slice(index + quote.length)}
    </> : text}</p>
    {index >= 0 && location?.origin && <button className="text-button evidence-return" type="button" onClick={onReturn}>返回材料</button>}
    {quote && index < 0 && <small>这条依据来自解析结果，但无法在当前保存的原文中精确定位，请人工核对。</small>}
  </details>
}
