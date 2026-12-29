import { updateDraftItem } from '../lib/workspace'
import type { DraftItem, ExtractionDraft } from '../types'
import { readAction } from './localActions'
import { isDeadline, reviewTaskTimePoints, tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'
import type { RecognitionResult, TaskSuggestionV2 } from './types'

const placeholder = '补充步骤（请编辑）'
const unavailable = '只能调整仍在待确认列表中的任务。'
const tooLarge = '调整后超出单份通知的容量，请保留原建议并分开处理。'

export function isReviewPlaceholder(item: DraftItem) {
  return item.suggestion.title.trim() === placeholder
}

function locate(draft: ExtractionDraft, result: RecognitionResult, itemId: string) {
  if (draft.workflowStatus === 'archived') return
  const item = draft.items.find(entry => entry.id === itemId && entry.status === '待确认')
  if (!item) return
  const id = item.suggestion.id
  const groups = [result.standaloneTasks, ...result.milestones.flatMap(stage => [
    stage.tasks, ...stage.workPackages.map(group => group.tasks),
  ])]
  const group = groups.find(entries => entries.some(task => task.tempId === id))
  const task = group?.find(entry => entry.tempId === id)
  if (!group || !task || tasksOf(result).filter(entry => entry.tempId === id).length !== 1) return
  const deadlines = reviewTaskTimePoints(result, id).filter(isDeadline)
  return { item, task, group, id, deadlines }
}

function distinct(values: string[]) {
  return [...new Set(values)]
}

function record(item: DraftItem, action: 'split' | 'merged', before: string, now: string): DraftItem {
  const history = item.history ?? []
  return { ...item, updatedAt: now, history: [...history, {
    id: item.id + '-' + action + '-' + history.length, field: '识别建议', actor: 'user',
    before, after: item.suggestion.title, entityType: 'draft', entityId: item.id, action, changedAt: now,
  }] }
}

function splitTitles(item: DraftItem, task: TaskSuggestionV2) {
  const title = item.suggestion.title.trim()
  const separator = [...title.matchAll(/并且|以及|并|、|和|及/gu)].find(match =>
    !item.suggestion.materials.some(name => {
      const start = title.indexOf(name)
      return start >= 0 && start <= match.index && match.index < start + name.length
    }))
  if (!separator) return
  const first = title.slice(0, separator.index).trim()
  const rest = title.slice(separator.index + separator[0].length).trim()
  const verb = task.actionVerb
  if (!first.startsWith(verb) || first === verb || !rest) return
  const next = readAction(rest, false)
  const nextVerb = next?.kind === 'task' && rest.startsWith(next.verb) ? next.verb : verb
  const object = rest.startsWith(nextVerb) ? rest.slice(nextVerb.length).trim() : rest
  if (!object) return
  return {
    first: { title: first, actionObject: first.slice(verb.length).trim() },
    second: { title: nextVerb + object, actionVerb: nextVerb, actionObject: object },
  }
}

function prepareSplit(draft: ExtractionDraft, itemId: string, now: string): ExtractionDraft | string {
  const result = structuredClone(draft.recognitionResult)
  const entry = result && locate(draft, result, itemId)
  if (!result || !entry) return unavailable
  const { item, task, group, id, deadlines } = entry
  if (isReviewPlaceholder(item)) return '请先填写补充步骤的名称和动作。'
  if (tasksOf(result).length >= 20) return tooLarge
  if (deadlines.length > 1) return '此项有多个截止时间，请先核对时间归属。'
  if (tasksOf(result).some(other => other.parentTempId === id || other.dependencyTempIds.includes(id))) {
    return '此任务已有子任务或后续依赖，拆分会改变其归属。'
  }
  const ids = new Set([
    ...tasksOf(result), ...result.materials, ...result.timePoints, ...result.events,
    ...result.milestones, ...result.milestones.flatMap(stage => stage.workPackages),
  ].map(entry => entry.tempId))
  let serial = 1
  while (ids.has('split-task-' + serial) || ids.has('split-time-' + serial)
    || draft.items.some(candidate => candidate.id === item.id + '-split-' + serial)) serial++
  const newId = 'split-task-' + serial
  const parts = splitTitles(item, task)
  const second = {
    ...task, tempId: newId, ...parts?.second,
    materialTempIds: [] as string[], timePointTempIds: [] as string[],
  }
  const moved = new Set<string>()
  if (parts) {
    Object.assign(task, parts.first)
    for (const material of result.materials) {
      if (!material.relatedTaskTempIds.includes(id) || !second.title.includes(material.name) || task.title.includes(material.name)) continue
      moved.add(material.name)
      second.materialTempIds.push(material.tempId)
      material.relatedTaskTempIds = material.relatedTaskTempIds.map(owner => owner === id ? newId : owner)
    }
    task.materialTempIds = task.materialTempIds.filter(key => !second.materialTempIds.includes(key))
    for (const action of [task, second]) {
      action.completionCriteria = ['核对是否已' + action.title]
    }
    // A shared time ID would make the second edit change the first deadline,
    // or disappear when the first item has already been confirmed.
    const deadline = deadlines[0]
    if (deadline) {
      const tempId = 'split-time-' + serial
      const relatedMaterialTempIds = deadline.relatedMaterialTempIds.filter(key => second.materialTempIds.includes(key))
      result.timePoints.push({ ...deadline, tempId, relatedTaskTempIds: [newId], relatedMaterialTempIds })
      deadline.relatedMaterialTempIds = deadline.relatedMaterialTempIds.filter(key => !second.materialTempIds.includes(key))
      second.timePointTempIds.push(tempId)
    }
  } else {
    Object.assign(second, {
      title: placeholder, actionVerb: '补充', actionObject: '步骤（请编辑）', description: '',
      selected: false, inferenceLevel: 'optional_suggestion', evidenceIds: [], completionCriteria: [],
    })
  }
  group.splice(group.indexOf(task) + 1, 0, second)
  if (!isRecognitionResult(result)) return tooLarge
  const first = parts ? updateDraftItem(draft, itemId, {
    title: task.title, nextAction: task.title, materials: item.suggestion.materials.filter(name => !moved.has(name)),
  }, undefined, now) : draft
  const added = record({
    id: item.id + '-split-' + serial, status: '待确认', updatedAt: now,
    selected: Boolean(parts && (item.selected ?? (task.selected !== false && task.inferenceLevel === 'explicit'))),
    suggestion: {
      ...item.suggestion, id: newId, title: second.title, nextAction: second.title,
      materials: item.suggestion.materials.filter(name => moved.has(name)),
      ...(!parts && { description: '', deadline: '', evidence: '', evidenceRefs: [], confidence: '低' }),
    },
  }, 'split', item.suggestion.title, now)
  const items = first.items.flatMap(candidate => candidate.id === itemId ? [candidate, added] : [candidate])
  return { ...first, items, updatedAt: now, recognitionResult: result }
}

export function splitReviewIssue(draft: ExtractionDraft, itemId: string): string | null {
  const outcome = prepareSplit(draft, itemId, draft.updatedAt)
  return typeof outcome === 'string' ? outcome : null
}

export function splitReviewItem(draft: ExtractionDraft, itemId: string, now = new Date().toISOString()): ExtractionDraft {
  const outcome = prepareSplit(draft, itemId, now)
  return typeof outcome === 'string' ? draft : outcome
}

function prepareMerge(draft: ExtractionDraft, sourceItemId: string, targetItemId: string, now: string): ExtractionDraft | string {
  const result = structuredClone(draft.recognitionResult)
  const source = result && locate(draft, result, sourceItemId)
  const target = result && locate(draft, result, targetItemId)
  if (!result || !source || !target || source.id === target.id) return unavailable
  if (isReviewPlaceholder(source.item) || isReviewPlaceholder(target.item)) return '请先填写补充步骤的名称和动作。'
  if (source.item.selected !== target.item.selected || source.task.selected !== target.task.selected
    || source.task.inferenceLevel !== target.task.inferenceLevel) {
    return '两项的勾选状态或适用条件不同，请分别保留。'
  }
  if (source.group !== target.group || source.task.parentTempId !== target.task.parentTempId) {
    return '只能合并同一阶段、同一工作包和同一层级的任务。'
  }
  if (source.task.dependencyTempIds.length || tasksOf(result).some(task =>
    task.parentTempId === source.id || task.dependencyTempIds.includes(source.id))) {
    return '此任务已有子任务或依赖，不能直接并入其他任务。'
  }
  const from = source.item.suggestion
  const to = target.item.suggestion
  const [a] = source.deadlines
  const [b] = target.deadlines
  if (source.deadlines.length > 1 || target.deadlines.length > 1 || from.deadline !== to.deadline
    || (a?.tempId !== b?.tempId && (!a || !b || !a.normalizedValue || a.normalizedValue !== b.normalizedValue
      || a.type !== b.type || a.needsConfirmation || b.needsConfirmation || a.selected !== b.selected))) {
    return '两项的截止时间或用途不一致，请分别保留或先核对截止时间。'
  }
  const replace = (ids: string[]) => distinct(ids.map(id => id === source.id ? target.id : id))
  for (const material of result.materials) material.relatedTaskTempIds = replace(material.relatedTaskTempIds)
  for (const point of result.timePoints) point.relatedTaskTempIds = replace(point.relatedTaskTempIds)
  if (a && b && a !== b) {
    if (a.relatedTaskTempIds.length > 1 || b.relatedTaskTempIds.length > 1) return '截止时间还关联其他任务，请分别保留。'
    b.evidenceIds = distinct([...b.evidenceIds, ...a.evidenceIds])
    b.relatedMaterialTempIds = distinct([...b.relatedMaterialTempIds, ...a.relatedMaterialTempIds])
    result.timePoints = result.timePoints.filter(point => point !== a)
  }
  const task = target.task
  task.materialTempIds = distinct([...task.materialTempIds, ...source.task.materialTempIds])
  task.timePointTempIds = distinct([...task.timePointTempIds, ...source.task.timePointTempIds]
    .map(id => a && b && id === a.tempId ? b.tempId : id))
  task.evidenceIds = distinct([...task.evidenceIds, ...source.task.evidenceIds])
  task.completionCriteria = distinct([...task.completionCriteria, ...source.task.completionCriteria])
  task.description = distinct([to.description, from.description || from.title].filter(Boolean)).join('；')
  source.task.selected = false
  source.task.materialTempIds = []
  source.task.timePointTempIds = []
  if (!isRecognitionResult(result)) return tooLarge
  const updated = updateDraftItem(draft, targetItemId, {
    description: task.description, materials: distinct([...to.materials, ...from.materials]),
    evidence: distinct([to.evidence, from.evidence].filter(Boolean)).join('；'),
    evidenceRefs: result.evidence.filter(ref => task.evidenceIds.includes(ref.id)),
  }, undefined, now)
  const rejected = updateDraftItem(updated, sourceItemId, {}, '已拒绝', now)
  const items = rejected.items.map(item => {
    if (item.id === sourceItemId) return { ...item, selected: false }
    return item.id === targetItemId ? record(item, 'merged', from.title, now) : item
  })
  return { ...rejected, items, recognitionResult: result }
}

export function mergeReviewIssue(draft: ExtractionDraft, sourceItemId: string, targetItemId: string): string | null {
  const outcome = prepareMerge(draft, sourceItemId, targetItemId, draft.updatedAt)
  return typeof outcome === 'string' ? outcome : null
}

export function mergeReviewItems(draft: ExtractionDraft, sourceItemId: string, targetItemId: string, now = new Date().toISOString()): ExtractionDraft {
  const outcome = prepareMerge(draft, sourceItemId, targetItemId, now)
  return typeof outcome === 'string' ? draft : outcome
}
