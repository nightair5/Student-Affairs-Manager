import { isDateOnly, parseBusinessDateTime } from '../lib/timeSemantics'
import type { EvidenceReference, ParsedSuggestion, TaskCategory } from '../types'
import { readAction } from './localActions'
import type { RecognitionResult } from './types'

const categories: TaskCategory[] = ['比赛', '保研', '课程', '老师任务', '其他']
const priorities = { 高: 'high', 中: 'medium', 低: 'low' } as const

// The source and its evidence share the same line boundaries. A material that
// also occurs in the title must still point to its own form field.
function entryLines(item: ParsedSuggestion) {
  const line = (id: string, field: EvidenceReference['field'], quote: string) => ({ id, field, quote })
  return [
    line('manual-title', 'title', '任务名称：' + item.title),
    line('manual-category', 'description', '分类：' + item.category),
    line('manual-deadline', 'deadline', '截止时间：' + item.deadline),
    line('manual-duration', 'description', '预计耗时：' + item.estimatedMinutes + ' 分钟'),
    line('manual-priority', 'description', '优先级：' + item.priority),
    line('manual-next', 'description', '下一步：' + item.nextAction),
    ...item.materials.map((name, i) => line('manual-attachment-' + i, 'materials', '材料：' + name)),
  ]
}

export function manualEntryText(suggestion: ParsedSuggestion): string {
  return entryLines(suggestion).map(line => line.quote).join('\n')
}

export function manualEntryIssue(item: ParsedSuggestion, timezone: string): string | null {
  if (!item.title.trim() || item.title.length > 80) return '任务名称请填写 1 至 80 个字。'
  if (!item.nextAction.trim() || item.nextAction.length > 496) return '下一步动作请填写 1 至 496 个字。'
  if (!Number.isInteger(item.estimatedMinutes) || item.estimatedMinutes < 5 || item.estimatedMinutes > 10080) {
    return '预计耗时请填写 5 至 10080 之间的整数分钟。'
  }
  if (!isDateOnly(item.deadline.slice(0, 10)) || !parseBusinessDateTime(item.deadline, timezone)
    || /^(?:1900-01-01|1970-01-01|9999-12-31)/u.test(item.deadline)) return '请核对截止日期和具体时间。'
  if (item.materials.length > 20 || item.materials.some(name => !name.trim() || name.length > 100)) {
    return '最多填写 20 项材料，每项名称请控制在 100 字以内。'
  }
  return null
}

// Standalone tasks have no project category slot. Seed the initial review
// from the user's fields, then let later edits override those defaults.
export function manualEntryFields(result: RecognitionResult): Partial<ParsedSuggestion> {
  if (result.modelName !== 'manual-entry') return {}
  const field = (id: string) => result.evidence.find(entry => entry.id === id && entry.extractionMethod === 'manual')?.quote
  const category = categories.find(value => field('manual-category') === '分类：' + value)
  const priority = field('manual-priority')?.replace(/^优先级：/u, '')
  const nextAction = field('manual-next')?.replace(/^下一步：/u, '')
  return {
    ...(category && { category }), ...(nextAction && { nextAction }),
    ...(priority === '高' || priority === '中' || priority === '低' ? { priority } : {}),
  }
}

export function buildManualEntry(suggestion: ParsedSuggestion, content: string, timezone: string): RecognitionResult {
  const issue = manualEntryIssue(suggestion, timezone)
  if (issue) throw new Error(issue)
  if (content !== manualEntryText(suggestion)) throw new Error('手动任务字段与保存的原文不一致，请重新核对。')
  let start = 0
  const evidence = entryLines(suggestion).map((line): EvidenceReference => {
    const textStart = start
    const textEnd = textStart + line.quote.length
    start = textEnd + 1
    return { ...line, quotedText: line.quote, sourceId: 'pending-source', textStart, textEnd, extractionMethod: 'manual', confidence: 1 }
  })
  const taskId = suggestion.id
  const timeId = 'manual-due'
  const materials = suggestion.materials.map((name, index) => ({
    tempId: 'manual-file-' + index, name, required: true, selected: true, confidence: 1,
    formatRequirements: [], namingRequirements: [], quantity: null, submissionChannel: null,
    relatedTaskTempIds: [taskId], evidenceIds: ['manual-attachment-' + index],
  }))
  const materialIds = materials.map(item => item.tempId)
  const action = readAction(suggestion.title, false)
  const explicit = action?.kind === 'task' && action.title === suggestion.title
  return {
    schemaVersion: '2.0', modelName: 'manual-entry', promptVersion: 'manual-entry-v1', createdAt: new Date().toISOString(),
    sourceSummary: {
      title: suggestion.title, sourceType: 'text', notificationType: 'uncertain', summary: content.slice(0, 800),
      requiresAction: true, actionReason: '用户手动填写一项任务',
    },
    projectMatch: { decision: 'standalone_task', matchedProjectId: null, suggestedProjectTitle: null, confidence: 1, reasons: ['手动录入独立任务'] },
    projectSuggestion: null, milestones: [], events: [], conflicts: [], ambiguities: [], ignoredContent: [],
    standaloneTasks: [{
      tempId: taskId, title: suggestion.title, hierarchyType: 'task', parentTempId: null, description: suggestion.description,
      actionVerb: explicit ? action.verb : '完成', actionObject: explicit ? action.object : suggestion.title,
      completionCriteria: [], estimatedMinutes: suggestion.estimatedMinutes, prioritySuggestion: priorities[suggestion.priority],
      statusSuggestion: 'todo', dependencyTempIds: [], materialTempIds: materialIds, timePointTempIds: [timeId],
      evidenceIds: evidence.filter(entry => entry.field !== 'materials').map(entry => entry.id),
      selected: true, inferenceLevel: 'explicit', userConfirmationRequired: true, confidence: 1,
    }],
    timePoints: [{
      tempId: timeId, type: 'task_deadline', rawText: suggestion.deadline, normalizedValue: suggestion.deadline,
      timezone, precision: 'exact', isAllDay: false, needsConfirmation: false, selected: true, confidence: 1,
      relatedTaskTempIds: [taskId], relatedMaterialTempIds: materialIds, evidenceIds: ['manual-deadline'],
    }],
    materials, evidence,
    quality: {
      overallConfidence: 1, hierarchyConfidence: 1, dateConfidence: 1, evidenceCoverage: 1, duplicateRisk: 0,
      overFragmentationRisk: 0, missingActionRisk: 0, needsHumanReview: true, reviewReasons: ['请核对手动填写的内容'],
    },
  }
}
