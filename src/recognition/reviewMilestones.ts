import type { DomainCommitSelection } from '../domain/v2/domainCommit'
import { workspaceSnapshotHash } from '../domain/v2/migration'
import type { WorkspaceV8 } from '../domain/v2/types'
import { tasksOf } from './reviewSelection'
import type { RecognitionResult, TaskSuggestionV2, WorkPackageSuggestion } from './types'

// Stage IDs are scoped to a draft, not to a project. A later choice of
// another project must not steal a previously confirmed stage or package.
function groupIds(workspace: WorkspaceV8, draftId: string, projectId: string, result: RecognitionResult) {
  const reserved = new Set(result.milestones.flatMap(stage => [stage.tempId, ...stage.workPackages.map(group => group.tempId)]))
  const owners = new Map([...workspace.milestones, ...workspace.workPackages].map(row => [row.id, row.projectId]))
  return (kind: 'milestone' | 'work-package', tempId: string) => {
    const owner = (key: string) => owners.get(kind + ':' + draftId + ':' + key)
    const existing = owner(tempId)
    if (!existing || existing === projectId) return tempId
    const base = kind + '-' + workspaceSnapshotHash([tempId, projectId]).slice(-8)
    let id = base
    let serial = 1
    while (reserved.has(id) || (owner(id) && owner(id) !== projectId)) id = base + '-' + serial++
    reserved.add(id)
    return id
  }
}

// This private recognition view is only used to construct a commit plan.
// The repository retains the original task graph for subsequent batches.
export function reviewMilestones(
  workspace: WorkspaceV8, draftId: string, projectId: string, result: RecognitionResult,
  requested: DomainCommitSelection, selection: DomainCommitSelection,
): RecognitionResult {
  if (!result.milestones.length) return result
  const groupId = groupIds(workspace, draftId, projectId, result)
  const active = new Set(requested.taskTempIds)
  const selected = (task: TaskSuggestionV2) => active.has(task.tempId)
  const supporting = new Set(selection.taskTempIds.filter(id => !active.has(id)))
  const standaloneTasks = [...result.standaloneTasks]
  const tasks = tasksOf(result)
  const omitted = tasks.filter(task => !selected(task))
  const hidden = new Set<string>()
  const used = new Set<string>()
  // A date, material or heading may share a quote with a pending sibling.
  // Only remove references that belong exclusively to omitted entities.
  function record(items: Array<{ tempId: string; evidenceIds: string[] }>, ids: string[]) {
    for (const item of items) {
      const owner = ids.includes(item.tempId) ? used : hidden
      item.evidenceIds.forEach(id => owner.add(id))
    }
  }
  record(tasks, requested.taskTempIds)
  record(result.timePoints, requested.timePointTempIds)
  record(result.materials, requested.materialTempIds)
  record(result.events, requested.eventTempIds)
  for (const stage of result.milestones) {
    for (const group of stage.workPackages) {
      if (!group.tasks.some(selected)) group.evidenceIds.forEach(id => hidden.add(id))
    }
    if (!stage.tasks.some(selected) && !stage.workPackages.some(group => group.tasks.some(selected))) {
      stage.evidenceIds.forEach(id => hidden.add(id))
    }
  }
  const quotes = new Map(result.evidence.map(ref => [ref.id, ref.quotedText ?? ref.quote]))
  const visibleEvidence = (ids: string[], title: string) =>
    ids.filter(id => !hidden.has(id) || used.has(id) || quotes.get(id)?.trim() === title)

  // Domain validation requires the previously accepted prerequisites too.
  // They are already stored, so never propose another group for them.
  function grouped(task: TaskSuggestionV2) {
    if (!supporting.has(task.tempId)) return true
    standaloneTasks.push(task)
    return false
  }

  function summary(group: WorkPackageSuggestion, tasks: TaskSuggestionV2[]) {
    const included = tasks.filter(selected)
    // A partial enumeration would be frozen permanently on the first commit.
    // Leave it to the UI to list the saved tasks. Preserve independent custom text.
    let objective = group.objective
    if (objective === tasks.map(task => task.title).join('、').slice(0, 300)) {
      objective = included.length === tasks.length
        ? included.map(task => requested.taskOverrides?.[task.tempId]?.title ?? task.title).join('、').slice(0, 300) : ''
    } else if (omitted.some(task => objective.includes(task.title) || (
      task.actionObject.length > 1 && objective.includes(task.actionObject)
      && !included.some(other => other.actionObject === task.actionObject)))) {
      objective = ''
    }
    return { objective, evidenceIds: visibleEvidence(group.evidenceIds, group.title) }
  }

  const milestones = result.milestones.map(stage => {
    const all = [...stage.tasks, ...stage.workPackages.flatMap(group => group.tasks)]
    const workPackages = stage.workPackages.map(group => ({
      ...group, ...summary(group, group.tasks), tempId: groupId('work-package', group.tempId), tasks: group.tasks.filter(grouped),
    }))
    // Domain collects the stage's evidence, not the package's separately.
    // Include only active package references, even on a later partial commit.
    const fields = summary(stage, all)
    const packageIds = workPackages.filter(group => group.tasks.some(selected)).flatMap(group => group.evidenceIds)
    return {
      ...stage, ...fields, evidenceIds: [...new Set([...fields.evidenceIds, ...packageIds])],
      tempId: groupId('milestone', stage.tempId),
      tasks: stage.tasks.filter(grouped), workPackages,
    }
  })
  const project = result.projectSuggestion
  return {
    ...result, milestones, standaloneTasks,
    projectSuggestion: project && {
      ...project, title: { ...project.title, evidenceIds: visibleEvidence(project.title.evidenceIds, project.title.value) },
    },
  }
}
