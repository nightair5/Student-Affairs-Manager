import type { MaterialSuggestionV2 } from '../recognition/types'

// A channel can appear earlier than a condition in the same source. Only
// use material-linked text naming the file, in the recorded reference order.
export function materialExcerpt(
  material: Pick<MaterialSuggestionV2, 'name' | 'evidenceIds'>,
  evidence: readonly { id: string; quote: string }[], source: string,
) {
  const name = material.name.replace(/\s/gu, '')
  if (!name || !source) return
  const byId = new Map(evidence.map(e => [e.id, e.quote]))
  const quote = material.evidenceIds.map(id => byId.get(id)).find(text =>
    text && text.replace(/\s/gu, '').includes(name) && source.includes(text))
  if (!quote) return
  return { quote, unique: source.indexOf(quote) === source.lastIndexOf(quote) }
}
