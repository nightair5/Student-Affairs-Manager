import { updateDraftItem } from '../lib/workspace'
import type { ExtractionDraft } from '../types'
import { primaryDeadline } from './reviewEdits'
import { materialChoices, tasksOf } from './reviewFacts'
import { isRecognitionResult } from './schema'
import type { MaterialSuggestionV2, RecognitionResult } from './types'

export type MaterialRename = Omit<MaterialSuggestionV2, 'name' | 'confidence'> & {
  draftId: string
  itemId: string
  taskId: string
  oldName: string
  newName: string
  taskSelected: boolean
}

export function inspectMaterialRename(draft: ExtractionDraft, itemId: string, names: readonly string[]): MaterialRename | undefined {
  const item = draft.items.find(candidate => candidate.id === itemId)
  const result = draft.recognitionResult
  if (!result || !item || item.status !== '待确认' || draft.workflowStatus === 'archived'
    || draft.status === '已确认' || draft.status === '已拒绝') return
  const taskId = item.suggestion.id
  const tasks = tasksOf(result)
  const owners = tasks.filter(candidate => candidate.tempId === taskId)
  const previous = item.suggestion.materials
  const next = names.map(name => name.trim())
  if (owners.length !== 1 || next.length > 20 || next.length !== previous.length || next.some(name => !name || name.length > 100)) return
  const removed = previous.filter(name => !next.includes(name))
  const added = next.filter(name => !previous.includes(name))
  if (removed.length !== 1 || added.length !== 1 || new Set(next).size !== next.length) return
  const owned = result.materials.filter(material => material.relatedTaskTempIds.includes(taskId))
  if (owned.some(material => material.name === added[0])) return
  const matches = owned.filter(material => material.name === removed[0] && material.selected !== false)
  if (matches.length !== 1) return
  const old = matches[0]
  if (result.materials.filter(entry => entry.tempId === old.tempId).length !== 1
    || tasks.some(task => task.materialTempIds.includes(old.tempId) !== old.relatedTaskTempIds.includes(task.tempId))
    || materialChoices(draft, taskId).flat().includes(old)) return
  if (!old.evidenceIds.length && !old.formatRequirements.length && !old.namingRequirements.length
    && !old.submissionChannel && old.quantity === null) return
  return {
    draftId: draft.id, itemId, taskId, tempId: old.tempId, oldName: old.name, newName: added[0],
    required: old.required, selected: old.selected, taskSelected: item.selected !== false,
    submissionChannel: old.submissionChannel, quantity: old.quantity, formatRequirements: [...old.formatRequirements],
    namingRequirements: [...old.namingRequirements], evidenceIds: [...old.evidenceIds], relatedTaskTempIds: [...old.relatedTaskTempIds],
  }
}

function freshId(result: RecognitionResult) {
  const used = new Set([...result.materials, ...result.timePoints, ...result.events, ...tasksOf(result)].map(m => m.tempId))
  let index = 1
  while (used.has('manual-material-' + index)) index++
  return 'manual-material-' + index
}

// Recheck the decision against the current draft. A name alone cannot identify
// the item the student saw when the question was first shown.
export function resolveMaterialRename(
  draft: ExtractionDraft, itemId: string, names: readonly string[], choice: 'rename' | 'replace',
  now = new Date().toISOString(), expected?: MaterialRename,
): ExtractionDraft {
  const check = inspectMaterialRename(draft, itemId, names)
  if (!check || (choice !== 'rename' && choice !== 'replace') || (expected && JSON.stringify(check) !== JSON.stringify(expected))) return draft
  const result = structuredClone(draft.recognitionResult!)
  const { taskId, tempId, newName } = check
  const owner = tasksOf(result).find(task => task.tempId === taskId)!
  const original = result.materials.find(material => material.tempId === tempId)!
  const before = JSON.stringify(original)
  const others = original.relatedTaskTempIds.filter(id => id !== taskId)
  const nextId = choice === 'rename' && !others.length ? tempId : freshId(result)
  const changed: MaterialSuggestionV2 = choice === 'rename'
    ? { ...original, name: newName, tempId: nextId, relatedTaskTempIds: [taskId] }
    : {
      name: newName, tempId: nextId, relatedTaskTempIds: [taskId], selected: true, required: original.required,
      formatRequirements: [], namingRequirements: [], quantity: null, submissionChannel: null, evidenceIds: [], confidence: 1,
    }
  if (others.length) {
    original.relatedTaskTempIds = others
    result.materials.push(changed)
  } else result.materials[result.materials.indexOf(original)] = changed
  owner.materialTempIds = owner.materialTempIds.map(id => id === tempId ? nextId : id)
  for (const point of result.timePoints) {
    if (!point.relatedMaterialTempIds.includes(tempId) || tempId === nextId) continue
    const linked = point.relatedTaskTempIds.includes(taskId)
    if (others.length && !linked) continue
    if (!point.relatedTaskTempIds.some(id => others.includes(id))) {
      point.relatedMaterialTempIds = point.relatedMaterialTempIds.filter(id => id !== tempId)
    }
    if (choice === 'rename' && linked) point.relatedMaterialTempIds.push(nextId)
  }
  if (choice === 'replace') primaryDeadline(result, taskId)?.relatedMaterialTempIds.push(nextId)
  if (!isRecognitionResult(result)) return draft
  const edited = updateDraftItem(draft, itemId, { materials: names.map(name => name.trim()) }, undefined, now)
  const entry = edited.items.find(item => item.id === itemId)?.history?.at(-1)
  if (!entry) return draft
  entry.field = choice === 'rename' ? '材料改名（保留原要求）' : '材料替换（不沿用原要求）'
  entry.before = before
  entry.after = JSON.stringify(changed)
  return { ...edited, recognitionResult: result }
}
