import type { DraftItem, ExtractionDraft } from '../types'
import { tasksOf } from './reviewSelection'
import type { MaterialSuggestionV2 } from './types'

// Match the same material IDs as the checklist. A title, date or array
// position cannot identify the destination of a second copy.
export function reviewChannels(item: DraftItem, materials: MaterialSuggestionV2[]) {
  const owned = materials.filter(m => m.relatedTaskTempIds.includes(item.suggestion.id))
  const names = new Set(owned.map(m => m.submissionChannel))
  const channels = [...names].filter((value): value is string => !!value)
  if (!channels.length) return
  const unchecked = (m: MaterialSuggestionV2) => item.selected !== false && m.selected === false
  const summary = names.size === 1 && !owned.some(unchecked) ? channels[0] : owned.flatMap(m => {
    if (!m.submissionChannel) return []
    const subject = owned.length > 1 ? m.name + '交至' : ''
    return [subject + m.submissionChannel + (unchecked(m) ? '（材料未选）' : '')]
  }).join('、')
  return { summary, destinations: channels.join('、') }
}

function recordChoice(
  item: DraftItem, field: '任务选择' | '材料选择', tempId: string, name: string, selected: boolean, now: string,
): DraftItem {
  const history = item.history ?? []
  return {
    ...item, updatedAt: now,
    history: [...history, {
      id: item.id + '-choice-' + history.length, field, entityType: 'draft', entityId: item.id,
      actor: 'user', action: selected ? 'selected' : 'deselected', changedAt: now,
      before: JSON.stringify({ tempId, name, selected: !selected }), after: JSON.stringify({ tempId, name, selected }),
    }],
  }
}

export function setReviewMaterial(
  draft: ExtractionDraft, tempId: string, selected: boolean, now = new Date().toISOString(),
): ExtractionDraft {
  const result = draft.recognitionResult
  if (!result || draft.workflowStatus === 'archived') return draft
  const matches = result.materials.filter(entry => entry.tempId === tempId)
  if (matches.length !== 1) return draft
  const material = matches[0]
  const owns = (item: DraftItem) => item.status === '待确认' && material.relatedTaskTempIds.includes(item.suggestion.id)
  if ((material.selected !== false) === selected || !draft.items.some(item => owns(item) && item.selected !== false)) return draft
  const materials = result.materials.map(entry => entry === material ? { ...material, selected } : entry)
  return {
    ...draft, updatedAt: now, recognitionResult: { ...result, materials },
    items: draft.items.map(item => {
      if (!owns(item)) return item
      // The form displays names, but two distinct submissions can have the
      // same name. Only remove the label when the last matching ID is off.
      const names = new Set(item.suggestion.materials)
      const present = materials.some(entry => entry.name === material.name && entry.selected !== false
        && entry.relatedTaskTempIds.includes(item.suggestion.id))
      if (present) names.add(material.name)
      else names.delete(material.name)
      return {
        ...recordChoice(item, '材料选择', tempId, material.name, selected, now),
        suggestion: { ...item.suggestion, materials: [...names] },
      }
    }),
  }
}

export function setTaskSelection(
  draft: ExtractionDraft, itemId: string, selected: boolean, now = new Date().toISOString(),
): ExtractionDraft {
  const item = draft.items.find(candidate => candidate.id === itemId)
  if (!item || item.status !== '待确认' || draft.workflowStatus === 'archived' || (item.selected !== false) === selected) return draft
  const result = draft.recognitionResult
  // An initially inactive conditional task has inactive required materials.
  // Supply these defaults once. Disabling a task thereafter only hides its
  // current selection, so restoring it never resets a manual correction.
  const task = result && tasksOf(result).find(candidate => candidate.tempId === item.suggestion.id)
  const required = result?.materials.filter(material => material.required
    && material.relatedTaskTempIds.length === 1 && material.relatedTaskTempIds[0] === item.suggestion.id) ?? []
  const firstActivation = selected && task && (task.selected === false || task.inferenceLevel !== 'explicit')
    && !item.history?.some(change => change.field === '任务选择')
    // Older drafts kept checkbox values without change history. A partially
    // selected set is already a choice and must not be reset to defaults.
    && required.length > 0 && required.every(material => material.selected === false)
  const names = new Set(item.suggestion.materials)
  const materials = firstActivation && result ? result.materials.map(material => {
    if (!required.includes(material)) return material
    names.add(material.name)
    return { ...material, selected: true }
  }) : undefined
  const updated = recordChoice(item, '任务选择', item.suggestion.id, item.suggestion.title, selected, now)
  return {
    ...draft, updatedAt: now,
    items: draft.items.map(candidate => candidate !== item ? candidate : {
      ...updated, selected, suggestion: materials ? { ...item.suggestion, materials: [...names] } : item.suggestion,
    }),
    recognitionResult: result && materials ? { ...result, materials } : result,
  }
}
