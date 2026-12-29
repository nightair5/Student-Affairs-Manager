import type { ExtractionDraft, ParsedSuggestion, RecognitionFeedbackRecord } from '../types'
import { materialInputError } from './reviewMaterialInput'
import { resolveMaterialRename, type MaterialRename } from '../recognition/materialRename'
import { updateReviewItem } from '../recognition/reviewEdits'
import { isReviewPlaceholder, mergeReviewIssue, mergeReviewItems, splitReviewIssue, splitReviewItem } from '../recognition/reviewStructure'

type ItemFeedback = Pick<RecognitionFeedbackRecord, 'action' | 'originalKind' | 'correctedKind'>

export interface DraftItemBindings {
  onEditItem: (edit: (current: ExtractionDraft) => ExtractionDraft, feedback?: ItemFeedback) => void
  onItemNotice: (notice: { text: string; undo?: () => void }) => void
}

// Validate against the panel's snapshot. Hand back a function so rapid edits
// and undo still apply to the latest draft in the owning workspace.
export function draftItemActions(draft: ExtractionDraft, onEditItem: DraftItemBindings['onEditItem'], notify: DraftItemBindings['onItemNotice']) {
  function update(itemId: string, patch: Partial<ParsedSuggestion>, status?: '待确认' | '已拒绝') {
    const error = patch.materials && materialInputError(patch.materials)
    if (error) {
      notify({ text: error })
      return false
    }
    const item = draft.items.find(candidate => candidate.id === itemId)
    if (!item) return false
    const changes = patch.title && (isReviewPlaceholder(item) || item.suggestion.nextAction === item.suggestion.title)
      ? { nextAction: patch.title, ...patch } : patch
    const now = new Date().toISOString()
    const edited = updateReviewItem(draft, itemId, changes, status, now)
    if (edited === draft && !status && Object.entries(changes).some(([field, value]) => item.suggestion[field as keyof ParsedSuggestion] !== value)) {
      notify({ text: '修改超出识别建议的容量，当前内容已保留，请缩短后再试。' })
      return false
    }
    const rejected = status === '已拒绝'
    const fields = Object.keys(patch)
    onEditItem(current => updateReviewItem(current, itemId, changes, status, now), fields.length || rejected ? {
      originalKind: 'task:' + itemId,
      correctedKind: rejected ? 'rejected' : 'fields:' + fields.sort().join(','),
      action: rejected ? 'rejected' : 'modified',
    } : undefined)
    return true
  }

  return {
    onUpdate: (itemId: string, patch: Partial<ParsedSuggestion>) => update(itemId, patch),
    onMaterialDecision(expected: MaterialRename, names: string[], choice: 'rename' | 'replace') {
      const now = new Date().toISOString()
      const edit = (current: ExtractionDraft) => resolveMaterialRename(current, expected.itemId, names, choice, now, expected)
      if (edit(draft) === draft) return false
      onEditItem(edit, {
        originalKind: 'task:' + expected.itemId, correctedKind: 'fields:materials', action: 'modified',
      })
      return true
    },
    onReject(itemId: string) {
      update(itemId, {}, '已拒绝')
      notify({ text: '已拒绝该建议，不会创建任务。', undo: () => update(itemId, {}, '待确认') })
    },
    onSplitTask(itemId: string) {
      const issue = splitReviewIssue(draft, itemId)
      if (issue) return notify({ text: issue })
      const now = new Date().toISOString()
      onEditItem(current => splitReviewItem(current, itemId, now), {
        originalKind: 'task:' + itemId, correctedKind: 'two_tasks', action: 'split',
      })
      notify({ text: '已拆成两条待确认任务，请分别核对标题、时间和材料。' })
    },
    onMergeTask(sourceItemId: string, targetItemId: string) {
      const issue = mergeReviewIssue(draft, sourceItemId, targetItemId)
      if (issue) return notify({ text: issue })
      const now = new Date().toISOString()
      onEditItem(current => mergeReviewItems(current, sourceItemId, targetItemId, now), {
        originalKind: 'task:' + sourceItemId, correctedKind: 'task:' + targetItemId, action: 'merged',
      })
      notify({ text: '已合并到目标建议；原建议保留为已拒绝记录，可追溯。' })
    },
  }
}
