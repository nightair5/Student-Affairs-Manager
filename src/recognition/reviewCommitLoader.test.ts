import { describe, expect, it } from 'vitest'
import type { ExtractionDraft } from '../types'
import { commitDomainPlan } from '../domain/v2/domainCommit'
import { buildLocalRecognition, recognitionToLegacySuggestions } from './pipeline'
import { createReviewCommitLoader } from './reviewCommitLoader'
import { buildReviewPlan, reviewPlanInput } from './reviewState'

describe('review actions load only when needed', () => {
  it('shares an in-flight load and reuses the loaded module offline', async () => {
    let calls = 0
    const load = createReviewCommitLoader(async () => {
      if (++calls > 1) throw new Error('offline')
      return import('./reviewCommit')
    })
    expect(calls).toBe(0)
    const opening = load()
    expect(load()).toBe(opening)
    const actions = await opening
    expect(actions?.buildReviewPlan).toBe(buildReviewPlan)
    expect(actions?.reviewPlanInput).toBe(reviewPlanInput)
    expect(actions?.commitDomainPlan).toBe(commitDomainPlan)
    expect(await load()).toBe(actions)
    expect(calls).toBe(1)
  })

  it('retries a missing chunk and retains the original draft and selection', async () => {
    const now = '2026-03-08T10:00:00+08:00'
    const result = buildLocalRecognition({
      sourceType: 'text', sourceTitle: '匿名通知', projects: [], timezone: 'Asia/Shanghai',
      referenceTime: new Date(now), content: '明天18点前提交报告。后天16点前上传海报。',
    })
    const draft: ExtractionDraft = {
      id: 'draft', sourceId: 'source', recognitionResult: result, status: '待确认', createdAt: now, updatedAt: now,
      items: recognitionToLegacySuggestions(result).map((suggestion, index) => ({
        id: suggestion.id, suggestion, selected: index === 1, status: '待确认', updatedAt: now,
      })),
    }
    const original = structuredClone(draft)
    let calls = 0
    const load = createReviewCommitLoader(async () => {
      if (++calls === 1) throw new Error('offline')
      return import('./reviewCommit')
    })
    expect(await load()).toBeNull()
    const actions = await load()
    const review = actions?.reviewPlanInput(draft, [])
    expect(review?.selection?.taskTempIds).toEqual([draft.items[1].suggestion.id])
    expect(review?.selection?.timePointTempIds).toEqual([result.timePoints[1].tempId])
    expect(draft).toEqual(original)
    expect(calls).toBe(2)
  })
})
