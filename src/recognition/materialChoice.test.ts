import { describe, expect, it } from 'vitest'
import { applyDomainCommitPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import type { WorkspaceV8 } from '../domain/v2/types'
import { buildLocalRecognition } from './pipeline'
import { buildReviewPlan, reviewDraft, reviewPlanInput, setTaskSelection, toggleReviewMaterial } from './reviewState'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function open(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '通知', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  for (const ref of result.evidence) expect(content).toContain(ref.quote)
  const base = createGoldenWorkspaceV8()
  const record = { id: 'choices', status: 'needs_review' as const, recognitionRunId: base.recognitionRuns[0].id,
    result, acceptedEntityTempIds: [], rejectedEntityTempIds: [], commitOperationIds: [], createdAt: result.createdAt, updatedAt: result.createdAt }
  const workspace: WorkspaceV8 = { ...base, extractionDrafts: [record], tasks: [], events: [], timePoints: [], materials: [],
    projects: [], milestones: [], workPackages: [], evidenceRefs: [], historyRecords: [], reminderRecords: [] }
  const view = workspaceV8ToLegacyView(workspace)
  const draft = reviewDraft(view.drafts[0], record)
  function save(chosen: typeof draft) {
    const saved = mergeLegacyViewIntoWorkspaceV8(workspace, { ...view, drafts: [chosen] })
    const restored = reviewDraft(workspaceV8ToLegacyView(saved).drafts[0], saved.extractionDrafts[0])
    const plan = reviewPlanInput(restored, [])
    expect(plan.error).toBe('')
    return workspaceV8ToLegacyView(applyDomainCommitPlan(saved, buildReviewPlan(saved, draft.id, plan.selection!)))
  }
  return { result, tasks: tasksOf(result), draft, save }
}

describe('an audience or a choice qualifies only the corresponding action or materials', () => {
  it.each(['已报名的同学', '使用校外数据的同学', '进入复试的学生', '已提交初稿的团队'])('does not create or preselect a task for %s', premise => {
    const { tasks, draft, result } = open(premise + '，请于4月8日前提交授权书。')
    expect(tasks.map(t => [t.title, t.selected])).toEqual([['提交授权书', false]])
    expect(draft.items[0].selected).toBe(false)
    expect(result.ambiguities.some(a => a.field === '适用对象' && a.message.includes(premise))).toBe(true)
  })

  it('does not preselect a separately qualified attachment or drop the main form', () => {
    const { draft, save } = open('请于4月8日前提交报名表，若使用校外数据，另附授权书。')
    expect(save(draft).tasks[0].materials.map(m => m.name)).toEqual(['报名表'])
  })

  it('does not make the required attachments optional after opting in to their task', () => {
    const { draft, save } = open('如已报名，请于4月8日前提交报名表并附上授权书。')
    expect(save(setTaskSelection(draft, draft.items[0].id, true)).tasks[0].materials.map(m => m.name)).toEqual(['报名表', '授权书'])
  })

  it.each(['提交视频、海报，二选一', '提交视频或海报（二选一）', '提交视频或海报', '提交视频、海报，任选其一'])('keeps one task and requires exactly one material for %s', clause => {
    const { draft, tasks, result } = open('请于4月8日前' + clause + '。')
    expect(tasks).toHaveLength(1)
    expect(tasks[0].selected).toBe(true)
    expect(result.materials.map(m => [m.name, m.selected])).toEqual([['视频', false], ['海报', false]])
    expect(reviewPlanInput(draft, []).error).toMatch(/选一/)
    result.materials[0].selected = true
    expect(reviewPlanInput(draft, []).selection?.materialTempIds).toHaveLength(1)
    result.materials[1].selected = true
    expect(reviewPlanInput(draft, [], draft.items[0].id).error).toMatch(/选一/)
  })

  it('retains the independent required form when the choice is only between attachments', () => {
    const { draft, result, save } = open('请于4月8日前提交报名表，另附作品视频或海报，二选一。')
    expect(result.materials.map(m => [m.name, m.required])).toEqual([['报名表', true], ['作品视频', false], ['海报', false]])
    result.materials[2].selected = true
    expect(save(draft).tasks[0].materials.map(m => m.name)).toEqual(['报名表', '海报'])
  })

  it('changes the selected alternative without silently adding both or dropping the form', () => {
    const { draft, result, save } = open('请于4月8日前提交申请表，另附作品视频或海报，二选一。')
    const first = toggleReviewMaterial(draft, result.materials[1].tempId, true)
    const second = toggleReviewMaterial(first, result.materials[2].tempId, true)
    expect(first.items[0].suggestion.materials).toEqual(['申请表', '作品视频'])
    expect(second.items[0].suggestion.materials).toEqual(['申请表', '海报'])
    expect(save(second).tasks[0].materials.map(m => m.name)).toEqual(['申请表', '海报'])
  })

  it('preserves a file format choice on a single compulsory material', () => {
    const { draft, result } = open('请于4月8日前提交PDF或DOC格式的论文。')
    expect(result.materials).toMatchObject([{ name: '论文', required: true, formatRequirements: ['PDF', 'DOC'] }])
    expect(reviewPlanInput(draft, []).error).toBe('')
  })

  it('does not turn a recipient of a request into an audience or suppress the next sentence', () => {
    expect(open('请联系已报名的同学。请于4月8日前上传授权书。').tasks.map(t => t.selected)).toEqual([true, true])
    expect(open('全体同学，请于4月8日前上传授权书。').tasks[0].selected).toBe(true)
    expect(open('已报名的同学。请于4月8日前上传授权书。').tasks[0].selected).toBe(true)
  })
})
