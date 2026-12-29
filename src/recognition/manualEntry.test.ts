import { describe, expect, it } from 'vitest'
import { CapturePersistenceService } from '../domain/v2/capture'
import { buildDomainCommitPlan, commitDomainPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import type { ParsedSuggestion } from '../types'
import { buildManualEntry, manualEntryFields, manualEntryText } from './manualEntry'
import { reviewDraft, reviewPlanInput, reviewTask } from './reviewState'
import { isRecognitionResult } from './schema'

const zone = 'Asia/Shanghai'
const entry: ParsedSuggestion = {
  id: 'manual-1', title: '研讨汇报', category: '老师任务', deadline: '2026-04-15T16:30',
  estimatedMinutes: 75, nextAction: '先下载模板', description: '由用户手动录入，仍需确认后创建。',
  priority: '高', materials: ['草图', '汇报稿'], evidence: '', confidence: '高',
}

describe('manual task intake', () => {
  it.each(['研讨汇报', '提交小组报告', '创新赛答辩'])('preserves one task without turning its next action into another task for %s', async title => {
    const suggestion = { ...entry, title }
    const text = manualEntryText(suggestion)
    const store = new MemoryWorkspaceRecordStore()
    const repository = new CanonicalWorkspaceRepository(store)
    const base = createGoldenWorkspaceV8()
    await repository.save(base)
    const capture = new CapturePersistenceService(repository)
    const handle = await capture.beginCapture({
      operationId: 'manual-check', sourceType: 'text', title, rawText: text,
      provider: 'manual', modelName: 'manual-entry', promptVersion: null, pipelineVersion: 'manual-entry-v1',
    })
    const result = await capture.recognize(handle, async () => buildManualEntry(suggestion, text, zone))
    expect(isRecognitionResult(result)).toBe(true)
    expect(result.standaloneTasks).toHaveLength(1)
    expect(result.events).toEqual([])
    expect(result.standaloneTasks[0]).toMatchObject({ title, prioritySuggestion: 'high', selected: true })
    expect(result.evidence.every(ref => ref.extractionMethod === 'manual' && text.includes(ref.quote))).toBe(true)
    const saved = (await repository.load())!
    expect(saved.tasks).toEqual(base.tasks)
    expect(saved.projects).toEqual(base.projects)
    const draft = workspaceV8ToLegacyView(saved).drafts.find(item => item.id === handle.draftId)!
    const reviewed = reviewDraft(draft, saved.extractionDrafts.find(item => item.id === draft.id))
    const selection = reviewPlanInput(reviewed, [])
    expect(selection.error).toBe('')
    const plan = buildDomainCommitPlan(saved, draft.id, selection.selection!)
    await commitDomainPlan(repository, plan)
    const reopened = (await new CanonicalWorkspaceRepository(store).load())!
    const task = workspaceV8ToLegacyView(reopened).tasks.find(task => task.id === plan.create.tasks[0].id)!
    expect(reopened.tasks).toHaveLength(base.tasks.length + 1)
    expect(reopened.projects).toEqual(base.projects)
    expect(reviewTask(task, reopened.tasks.find(t => t.id === task.id))).toMatchObject({
      priority: '高',
      title, category: entry.category, nextAction: entry.nextAction, deadline: entry.deadline, estimatedMinutes: 75,
    })
    expect(task.materials.map(m => m.name)).toEqual(entry.materials)
    expect(plan.create.materials.every(m => m.deadlineTimePointId === plan.create.timePoints[0].id)).toBe(true)
    expect(plan.create.evidenceRefs.every(ref => ref.sourceVersionId === handle.sourceVersionId
      && ref.quotedText && text.slice(ref.textStart!, ref.textEnd!) === ref.quotedText)).toBe(true)
  })

  it('keeps multiline source references correct even with repeated words and punctuation', () => {
    const input = { ...entry, category: '课程' as const, title: '课程：先下载模板', priority: '低' as const, materials: [] }
    const result = buildManualEntry(input, manualEntryText(input), zone)
    expect(manualEntryFields(result)).toEqual({ category: '课程', priority: '低', nextAction: entry.nextAction })
    expect(manualEntryFields({ ...result, modelName: 'local-rules' })).toEqual({})
    expect(result.materials).toEqual([])
    expect(result.standaloneTasks[0].prioritySuggestion).toBe('low')
  })

  it.each([
    { deadline: '2026-02-30T12:30' }, { deadline: '1970-01-01T10:00' },
    { materials: Array.from({ length: 21 }, (_, i) => '材料' + i) }, { title: 'x'.repeat(81) },
    { estimatedMinutes: 0 }, { nextAction: ' ' },
  ])('does not silently alter an invalid or oversized manual entry %#', patch => {
    const input = { ...entry, ...patch }
    expect(() => buildManualEntry(input, manualEntryText(input), zone)).toThrow()
  })

  it('rejects source text which omits manual fields', () => {
    expect(() => buildManualEntry(entry, entry.title, zone)).toThrow(/原文/u)
  })
})
