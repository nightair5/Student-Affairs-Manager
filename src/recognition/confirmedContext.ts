import type { WorkspaceV8 } from '../domain/v2/types'

/** Source headings are display context, never a request to create a project.
 * Resolve only committed evidence for the same draft, entity and source
 * version. A user's chosen project stage takes precedence over the source. */
export function confirmedContext(workspace?: WorkspaceV8 | null) {
  const stageLabels = new Map<string, string>()
  if (!workspace) return { stageLabels }
  const stages = new Map(workspace.milestones.map(stage => [stage.id, stage]))
  const runs = new Map(workspace.recognitionRuns.map(run => [run.id, run.sourceVersionId]))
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
    const version = versions.get(runs.get(draft.recognitionRunId) ?? '')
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
  }
  return { stageLabels }
}
