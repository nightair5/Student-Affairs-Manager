import type { WorkspaceV8 } from '../domain/v2/types'
import { hasVenueQuestion } from './eventVenue'
import type { EventSuggestion, RecognitionResult } from './types'

// P23 stores the whole event quote on the committed record. A shorter
// venue clause may only survive as an ambiguity citation in the draft.
function venueCheck(result: RecognitionResult, event: EventSuggestion) {
  const anchor = event.evidenceIds[0]
  if (result.events.some(other => other !== event && other.evidenceIds[0] === anchor)) return
  const body = result.evidence.find(item => item.id === anchor)
  if (body?.field !== 'description' || (body.quotedText ?? body.quote) !== event.description) return
  const notes = result.ambiguities.filter(item => item.field === '活动地点' && item.evidenceIds[0] === anchor)
  if (notes.length !== 1) return
  const [note] = notes
  const extra = note.evidenceIds.filter(id => !event.evidenceIds.includes(id))
  if (extra.length > 1) return
  const ref = result.evidence.find(item => item.id === (extra[0] ?? anchor))
  const quote = ref?.quotedText ?? ref?.quote
  if (ref?.field !== 'description' || !quote || !event.description.includes(quote)) return
  // Recognize only the two local templates. Never relay arbitrary message text.
  if (note.message === '“' + event.title + '”的地点待通知，请留意后续安排。'
    && extra.length && /地点|场地|教室|会场|会议室|地址/u.test(quote)) return '地点待通知'
  if (note.message !== '“' + event.title + '”的地点还不能确定，请核对原文。') return
  // A second venue clause and a choice within the original clause are
  // distinct shapes. An unrelated event quote alone proves neither.
  if (hasVenueQuestion(quote, extra.length === 1)) return '地点待核对，展开查看原文'
}

/** Source headings are display context, never a request to create a project.
 * Resolve only committed evidence for the same draft, entity and source
 * version. A user's chosen project stage takes precedence over the source. */
export function confirmedContext(workspace?: WorkspaceV8 | null) {
  const stageLabels = new Map<string, string>()
  const eventNotes = new Map<string, string>()
  const venueChecks = new Map<string, string>()
  if (!workspace) return { stageLabels, eventNotes, venueChecks }
  const stages = new Map(workspace.milestones.map(stage => [stage.id, stage]))
  const runs = new Map(workspace.recognitionRuns.map(run => [run.id, run]))
  const currentVersions = new Map(workspace.sources.map(source => [source.id, source.currentVersionId]))
  const versions = new Map(workspace.sourceVersions.map(version => [version.id, version]))
  const drafts = new Map(workspace.extractionDrafts.map(draft => [draft.id, draft]))
  const evidence = new Map(workspace.evidenceRefs.map(ref => [ref.id, ref]))
  for (const entity of [...workspace.tasks, ...workspace.events]) {
    if ('milestoneId' in entity && entity.milestoneId) {
      const current = stages.get(entity.milestoneId)
      if (current && entity.projectId === current.projectId) stageLabels.set(entity.id, current.title)
      continue
    }
    const kind = 'milestoneId' in entity ? 'task' : 'event'
    const tempId = entity.legacyData?.recognitionTempId
    const ids = entity.legacyData?.evidenceIds
    if (typeof tempId !== 'string' || !tempId || !Array.isArray(ids)
      || !entity.id.startsWith(kind + ':') || !entity.id.endsWith(':' + tempId)) continue
    const draftId = entity.id.slice(kind.length + 1, -(tempId.length + 1))
    const draft = drafts.get(draftId)
    if (!draft || draft.result?.modelName !== 'local-rules') continue
    const run = runs.get(draft.recognitionRunId)
    const version = versions.get(run?.sourceVersionId ?? '')
    if (!version?.rawText) continue
    const refs = ids.flatMap(id => {
      if (typeof id !== 'string') return []
      const ref = evidence.get('evidence:' + draftId + ':' + id)
      return ref?.sourceVersionId === version.id && ref.legacyData?.recognitionEvidenceId === id
        && ref.quotedText && version.rawText?.includes(ref.quotedText) ? [ref] : []
    })
    const headings = refs.filter(ref => ref.fieldPath === 'milestone')
    if (headings.length === 1 && headings[0].quotedText && headings[0].quotedText.length <= 100) {
      stageLabels.set(entity.id, headings[0].quotedText)
    }
    if ('milestoneId' in entity) continue
    const event = draft.result.events.find(item => item.tempId === tempId)
    if (!event) continue
    // Identical reminders can share a citation. The activity's own quote must
    // also be in this note, this committed event and this source version.
    const anchor = event.evidenceIds[0]
    const byId = new Map(refs.map(ref => [ref.legacyData?.recognitionEvidenceId, ref]))
    if (!anchor || byId.get(anchor)?.quotedText !== event.description) continue
    if (!entity.location?.trim() && !event.location?.trim() && entity.description === event.description
      && byId.get(anchor)?.fieldPath === 'description' && run?.provider === 'local-rules' && run.status === 'succeeded'
      && currentVersions.get(version.sourceId) === version.id
      && (draft.status === 'confirmed' || draft.status === 'partially_confirmed')
      && draft.acceptedEntityTempIds.includes(tempId) && !draft.rejectedEntityTempIds.includes(tempId)) {
      const check = venueCheck(draft.result, event)
      if (check) venueChecks.set(entity.id, check)
    }
    const notes = draft.result.ambiguities.filter(note => note.field === '会前材料'
      && note.evidenceIds[0] !== anchor && note.evidenceIds.slice(1).includes(anchor)
      && event.evidenceIds.includes(note.evidenceIds[0]))
    if (notes.length !== 1) continue
    const note = byId.get(notes[0].evidenceIds[0])
    if (note?.fieldPath === 'description' && note.quotedText) eventNotes.set(entity.id, note.quotedText)
  }
  return { stageLabels, eventNotes, venueChecks }
}
