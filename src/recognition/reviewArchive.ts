import type { Event, ExtractionDraft, Source } from '../types'

export function archivedReviews(drafts: ExtractionDraft[]) {
  return drafts.filter(d => d.workflowStatus === 'archived' && (d.recognitionResult || d.items.some(i => i.status === '待确认')))
}

// Archiving is a queue action. Keep selection, per-item decisions and evidence
// intact. A source may belong to more than one recognition attempt.
export function changeReviewArchive(
  drafts: ExtractionDraft[], sources: Source[], events: Event[], ids: string[], archive: boolean, now: string,
) {
  const wanted = new Set(ids)
  const affected = new Set<string>()
  const changed: string[] = []
  const saved = new Set(events.map(e => e.id))
  const nextDrafts = drafts.map((draft): ExtractionDraft => {
    if (!wanted.has(draft.id)) return draft
    if (archive ? draft.workflowStatus !== 'needs_review' && draft.workflowStatus !== 'partially_confirmed'
      : draft.workflowStatus !== 'archived') return draft
    affected.add(draft.sourceId)
    changed.push(draft.id)
    if (archive) return { ...draft, workflowStatus: 'archived', updatedAt: now }
    const partial = draft.items.some(i => i.status === '已确认')
      || draft.recognitionResult?.events.some(e => saved.has('event:' + draft.id + ':' + e.tempId))
    return { ...draft, status: partial ? '部分确认' : '待确认',
      workflowStatus: partial ? 'partially_confirmed' : 'needs_review', updatedAt: now }
  })
  const nextSources = sources.map((source): Source => {
    if (!affected.has(source.id)) return source
    const related = nextDrafts.filter(d => d.sourceId === source.id)
    if (related.some(d => d.workflowStatus === 'processing') || source.status === 'confirmed') return source
    const partial = related.some(d => d.workflowStatus === 'partially_confirmed')
    const pending = related.some(d => d.workflowStatus === 'needs_review')
    if (!partial && !pending && related.some(d => d.workflowStatus === 'confirmed')) return source
    return { ...source, updatedAt: now, status: partial ? 'partially_confirmed' : pending ? 'needs_review' : 'archived',
      extractionStatus: partial ? '部分确认' : pending ? '待确认' : '已拒绝' }
  })
  return { drafts: nextDrafts, sources: nextSources, changed }
}
