import { isDateOnly, parseBusinessDateTime, resolveWorkspaceTimeZone } from '../lib/timeSemantics'
import { updateDraftItem } from '../lib/workspace'
import type { DraftItem, ExtractionDraft, ParsedSuggestion } from '../types'
import { isDeadline, materialChoices, reviewTaskTimePoints, reviewTitle, tasksOf } from './reviewFacts'
import { isRecognitionResult } from './schema'
import type { RecognitionResult, TaskSuggestionV2, TimePointSuggestionV2 } from './types'

function editedDeadline(value: string, timezone: string): string {
  if (!isDateOnly(value.slice(0, 10)) || /^(?:1900-01-01|1970-01-01|9999-12-31)/u.test(value)) return ''
  return isDateOnly(value) || parseBusinessDateTime(value, timezone) ? value : ''
}

function nextId(result: RecognitionResult, kind: 'time' | 'material'): string {
  const entries = kind === 'time' ? result.timePoints : result.materials
  let index = 1
  while (entries.some((entry) => entry.tempId === `manual-${kind}-${index}`)) index++
  return `manual-${kind}-${index}`
}

// A committed v8 entity keeps its original ID on subsequent partial commits.
// Isolate the edited task before changing a shared date or attachment.
function isolateSharedFacts(result: RecognitionResult, task: TaskSuggestionV2, names: string[], choiceIds: Set<string>) {
  const id = task.tempId
  const deadlines = reviewTaskTimePoints(result, id).filter(isDeadline)
  const owners = new Map(result.materials.map((material) => [material.tempId, material.relatedTaskTempIds]))
  for (const point of deadlines) {
    if (!point.relatedTaskTempIds.some((owner) => owner !== id)) continue
    const copy = {
      ...point, tempId: nextId(result, 'time'), relatedTaskTempIds: [id],
      relatedMaterialTempIds: point.relatedMaterialTempIds.filter((key) => owners.get(key)?.includes(id) || task.materialTempIds.includes(key)),
    }
    point.relatedTaskTempIds = point.relatedTaskTempIds.filter((owner) => owner !== id)
    point.relatedMaterialTempIds = point.relatedMaterialTempIds.filter((key) => !copy.relatedMaterialTempIds.includes(key)
      || owners.get(key)?.some((owner) => point.relatedTaskTempIds.includes(owner)))
    task.timePointTempIds = task.timePointTempIds.map((key) => key === point.tempId ? copy.tempId : key)
    result.timePoints.push(copy)
  }
  for (const material of [...result.materials]) {
    if (!material.relatedTaskTempIds.includes(id) || !material.relatedTaskTempIds.some((owner) => owner !== id)) continue
    // Isolate unchecked alternatives too, so selecting one later cannot change a different task.
    const isChoice = choiceIds.has(material.tempId)
    if (!isChoice && material.selected === false && !names.includes(material.name)) continue
    const copy = { ...material, tempId: nextId(result, 'material'), relatedTaskTempIds: [id] }
    if (isChoice) choiceIds.add(copy.tempId)
    material.relatedTaskTempIds = material.relatedTaskTempIds.filter((owner) => owner !== id)
    task.materialTempIds = task.materialTempIds.map((key) => key === material.tempId ? copy.tempId : key)
    result.materials.push(copy)
    for (const point of result.timePoints) {
      if (!point.relatedTaskTempIds.includes(id) || !point.relatedMaterialTempIds.includes(material.tempId)) continue
      point.relatedMaterialTempIds = point.relatedTaskTempIds.length === 1
        ? point.relatedMaterialTempIds.map((key) => key === material.tempId ? copy.tempId : key)
        : [...point.relatedMaterialTempIds, copy.tempId]
    }
  }
}

export function primaryDeadline(result: RecognitionResult, taskId: string) {
  const deadlines = reviewTaskTimePoints(result, taskId).filter(isDeadline)
  const selected = deadlines.filter((point) => point.selected !== false)
  const points = selected.length ? selected : deadlines
  return points.find((point) => point.type === 'task_deadline')
    ?? points.find((point) => point.type === 'submission_deadline')
    ?? points.find((point) => point.type === 'registration_deadline')
}

function setDeadline(result: RecognitionResult, task: TaskSuggestionV2, value: string, timezone: string) {
  const current = primaryDeadline(result, task.tempId)
  if (!value && !current) return
  const dateOnly = isDateOnly(value)
  const point: TimePointSuggestionV2 = {
    tempId: current?.tempId ?? nextId(result, 'time'), type: current?.type ?? 'task_deadline',
    rawText: current?.rawText ?? '用户补充截止时间', evidenceIds: current?.evidenceIds ?? [],
    normalizedValue: value || null, timezone, precision: !value ? 'vague' : dateOnly ? 'date_only' : 'exact',
    isAllDay: dateOnly, needsConfirmation: !value, selected: Boolean(value), confidence: value ? 1 : 0,
    relatedTaskTempIds: [task.tempId], relatedMaterialTempIds: current?.relatedMaterialTempIds ?? [...task.materialTempIds],
  }
  if (current) Object.assign(current, point)
  else result.timePoints.push(point)
  task.timePointTempIds = [point.tempId, ...task.timePointTempIds.filter((id) => id !== point.tempId)]
}

function setMaterials(result: RecognitionResult, task: TaskSuggestionV2, previous: string[], names: string[], choiceIds: ReadonlySet<string>) {
  const owned = result.materials.filter((material) => material.relatedTaskTempIds.includes(task.tempId))
  // The text list edits the selection, never the source alternatives or their evidence.
  const removed = owned.filter((material) => !choiceIds.has(material.tempId) && material.selected !== false
    && previous.includes(material.name) && !names.includes(material.name))
  const added = names.filter((name) => !owned.some((material) => material.name === name))
  if (removed.length === 1 && added.length === 1 && previous.length === names.length) {
    removed[0].name = added[0]
    removed.length = 0
    added.length = 0
  }
  const deleted = new Set(removed.map((material) => material.tempId))
  task.materialTempIds = task.materialTempIds.filter((id) => !deleted.has(id))
  result.materials = result.materials.filter((material) => !deleted.has(material.tempId))
  for (const point of result.timePoints) {
    point.relatedMaterialTempIds = point.relatedMaterialTempIds.filter((id) => !deleted.has(id))
  }
  for (const material of owned) {
    const selected = names.includes(material.name)
    if (choiceIds.has(material.tempId)) {
      // Unchanged labels can refer to distinct IDs in different groups.
      if (selected !== previous.includes(material.name)) material.selected = selected
    } else if (selected) material.selected = true
  }
  const deadline = primaryDeadline(result, task.tempId)
  for (const name of added) {
    const tempId = nextId(result, 'material')
    result.materials.push({
      tempId, name, selected: true, required: true, relatedTaskTempIds: [task.tempId],
      evidenceIds: [], confidence: 1, formatRequirements: [], namingRequirements: [], quantity: null, submissionChannel: null,
    })
    task.materialTempIds.push(tempId)
    deadline?.relatedMaterialTempIds.push(tempId)
  }
}

export function updateReviewItem(
  draft: ExtractionDraft,
  itemId: string,
  patch: Partial<ParsedSuggestion>,
  status?: DraftItem['status'],
  now?: string,
): ExtractionDraft {
  const item = draft.items.find((candidate) => candidate.id === itemId)
  if (!item || item.status === '已确认' || status === '已确认' || draft.workflowStatus === 'archived') return draft
  if (item.status === '已拒绝') return status === '待确认' ? updateDraftItem(draft, itemId, {}, status, now) : draft
  if (patch.title !== undefined && patch.nextAction === undefined) {
    patch = { ...patch, ...reviewTitle(item, patch.title) }
  }
  const source = draft.recognitionResult
  if (!source || (patch.materials === undefined && patch.deadline === undefined && patch.priority === undefined)) {
    return updateDraftItem(draft, itemId, patch, status, now)
  }
  const id = item.suggestion.id
  const timezone = resolveWorkspaceTimeZone(primaryDeadline(source, id)?.timezone ?? source.timePoints[0]?.timezone)
  const changes = { ...patch }
  if (patch.materials !== undefined) changes.materials = [...new Set(patch.materials.map((name) => name.trim()).filter(Boolean))]
  if (patch.deadline !== undefined) changes.deadline = editedDeadline(patch.deadline, timezone)
  const updated = updateDraftItem(draft, itemId, changes, status, now)
  const deadlineChanged = changes.deadline !== undefined && changes.deadline !== item.suggestion.deadline
  const materialsChanged = changes.materials !== undefined && JSON.stringify(changes.materials) !== JSON.stringify(item.suggestion.materials)
  const priorityChanged = changes.priority !== undefined && changes.priority !== item.suggestion.priority
  if (!deadlineChanged && !materialsChanged && !priorityChanged) return updated
  const result = structuredClone(source)
  const task = tasksOf(result).find((candidate) => candidate.tempId === id)
  if (!task) return draft
  if (priorityChanged) task.prioritySuggestion = changes.priority === '高' ? 'high' : changes.priority === '低' ? 'low' : 'medium'
  const choiceIds = new Set(materialChoices(draft, id).flat().map(option => option.tempId))
  if (deadlineChanged || materialsChanged) isolateSharedFacts(result, task, changes.materials ?? [], choiceIds)
  if (deadlineChanged && changes.deadline !== undefined) setDeadline(result, task, changes.deadline, timezone)
  if (materialsChanged && changes.materials) setMaterials(result, task, item.suggestion.materials, changes.materials, choiceIds)
  return isRecognitionResult(result) ? { ...updated, recognitionResult: result } : draft
}
