import { describe, expect, it } from 'vitest'
import { applyDomainCommitPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import type { WorkspaceV8 } from '../domain/v2/types'
import { buildLocalRecognition } from './pipeline'
import { updateReviewItem } from './reviewEdits'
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

describe('必交材料与单独的任选组', () => {
  it('清空已选材料后仍须选择，原始候选及其依据可恢复并重新确认', () => {
    const { draft, result, save } = open('请于4月12日17点前在学院网站上传报告或海报（二选一）。')
    const id = draft.items[0].id
    const chosen = toggleReviewMaterial(draft, result.materials[0].tempId, true)
    const cleared = updateReviewItem(chosen, id, { materials: [] })
    expect(reviewPlanInput(cleared, []).error).toMatch(/报告、海报中选一/u)
    expect(reviewPlanInput(cleared, [], id).error).toMatch(/选一/u)
    expect(cleared.recognitionResult).toEqual(result)
    expect(cleared.items[0].suggestion.materials).toEqual([])
    expect(cleared.items[0].history?.at(-1)).toMatchObject({ actor: 'user', field: '识别建议' })
    const second = toggleReviewMaterial(cleared, result.materials[1].tempId, true)
    expect(save(second).tasks[0].materials.map(m => m.name)).toEqual(['海报'])
    const first = updateReviewItem(second, id, { materials: ['报告'] })
    expect(save(first).tasks[0].materials.map(m => m.name)).toEqual(['报告'])
    expect(reviewPlanInput(updateReviewItem(first, id, { materials: ['报告', '海报'] }), []).error).toMatch(/选一/u)
  })

  it('用手填附件替换某组选项时，保留其余必交件和已选组，手填附件不冒用原文', () => {
    const { draft, result, save } = open('请在学院网站上传申请书和（成绩单或奖状，二选一）和（身份证或学生证，二选一）。')
    const one = toggleReviewMaterial(draft, result.materials[1].tempId, true)
    const both = toggleReviewMaterial(one, result.materials[4].tempId, true)
    const changed = updateReviewItem(both, draft.items[0].id, { materials: ['申请书', '手填附件', '学生证'] })
    expect(reviewPlanInput(changed, []).error).toMatch(/成绩单、奖状中选一/u)
    const unchecked = toggleReviewMaterial(both, result.materials[1].tempId, false)
    expect(changed.recognitionResult?.materials.slice(0, 5)).toEqual(unchecked.recognitionResult?.materials)
    expect(changed.recognitionResult?.materials[5]).toMatchObject({
      name: '手填附件', selected: true, submissionChannel: null, evidenceIds: [],
    })
    const restored = toggleReviewMaterial(changed, result.materials[2].tempId, true)
    expect(save(restored).tasks[0].materials.map(m => m.name)).toEqual(['申请书', '奖状', '学生证', '手填附件'])
  })

  it('新增附件时不会顺带勾选与必交件同名的另一选项', () => {
    const { draft, result, save } = open('请提交成绩单和（成绩单或奖状，二选一）。')
    const chosen = toggleReviewMaterial(draft, result.materials[2].tempId, true)
    const edited = updateReviewItem(chosen, draft.items[0].id, { materials: ['成绩单', '奖状', '补充说明'] })
    expect(edited.recognitionResult?.materials.slice(0, 3)).toEqual(chosen.recognitionResult?.materials)
    expect(save(edited).tasks[0].materials.map(m => m.name)).toEqual(['成绩单', '奖状', '补充说明'])
  })

  it.each([
    ['请交申请表，另附身份证或学生证复印件（二选一）', '申请表', '身份证', '学生证复印件'],
    ['请提交申请书和（成绩单或奖状，二选一）', '申请书', '成绩单', '奖状'],
    ['请提交申请书及（成绩单、获奖证明任选其一）', '申请书', '成绩单', '获奖证明'],
    ['请提交（身份证或学生证，二选一）和报名表', '报名表', '身份证', '学生证'],
    ['请提交（身份证或学生证）和报名表', '报名表', '身份证', '学生证'],
    ['报名表必交，推荐信和证书任选其一', '报名表', '推荐信', '证书'],
    ['报名表必须交，推荐信和证书任选其一', '报名表', '推荐信', '证书'],
    ['请提交报名表，材料包括推荐信和证书任选其一', '报名表', '推荐信', '证书'],
    ['请提交报名表，推荐信和证书 ，任选其一', '报名表', '推荐信', '证书'],
    ['请提交报名表，讲义或截图任选其一', '报名表', '讲义', '截图'],
    ['请提交报名表，材料包括讲义或截图任选其一', '报名表', '讲义', '截图'],
    ['请提交报名表，另附讲义或截图（二选一）', '报名表', '讲义', '截图'],
    ['请提交报名表，推荐信和证书，任选其一', '报名表', '推荐信', '证书'],
    ['请提交报名表，推荐信或护照，任选其一', '报名表', '推荐信', '护照'],
    ['请提交报名表，另附推荐信或奖状（二选一）', '报名表', '推荐信', '奖状'],
  ])('换选后保留独立必交件 %s', (body, fixed, left, right) => {
    const { result, tasks, draft, save } = open(body + '。')
    expect(tasks).toHaveLength(1)
    expect(tasks[0].selected).toBe(true)
    if (body.startsWith('报名表必')) expect(tasks[0].title).toBe('交报名表')
    expect(result.materials).toHaveLength(3)
    expect(result.materials.filter(m => m.required || m.selected).map(m => m.name)).toEqual([fixed])
    const choices = result.materials.filter(m => !m.required)
    expect(choices.map(m => m.name)).toEqual([left, right])
    expect(result.ambiguities.filter(a => a.field === '材料选择').map(a => a.options)).toEqual([[left, right]])
    expect(reviewPlanInput(draft, []).error).toMatch(/选一/u)
    const first = toggleReviewMaterial(draft, choices[0].tempId, true)
    const second = toggleReviewMaterial(first, choices[1].tempId, true)
    expect(save(second).tasks[0].materials.map(m => m.name).sort()).toEqual([fixed, right].sort())
  })

  it('两组选项各自保留原始依据，缺任一组均要提示', () => {
    const groups = ['（成绩单或奖状，二选一）', '(身份证 或 学生证, 二选一)']
    const { draft, result, tasks, save } = open('请于明天17点前提交申请书和' + groups.join('和') + '。')
    expect(tasks).toHaveLength(1)
    expect(result.timePoints.map(item => item.normalizedValue)).toEqual(['2026-03-09T17:00:00+08:00'])
    const choices = result.ambiguities.filter(a => a.field === '材料选择')
    expect(choices.map(a => a.options)).toEqual([['成绩单', '奖状'], ['身份证', '学生证']])
    expect(choices.map(a => result.evidence.find(e => a.evidenceIds.includes(e.id))?.quote)).toEqual(groups)
    const one = toggleReviewMaterial(draft, result.materials[1].tempId, true)
    expect(reviewPlanInput(one, []).error).toMatch(/选一/u)
    const both = toggleReviewMaterial(one, result.materials[4].tempId, true)
    expect(save(both).tasks[0].materials.map(m => m.name)).toEqual(['申请书', '成绩单', '学生证'])
  })

  it.each(['自愿另附', '可选附上', '如已入围，另附', '可选', '自愿提供'])('附加条件独立于必交的报名表 %s', prefix => {
    const { draft, save, result } = open('请提交报名表，' + prefix + '推荐信或证书（二选一）。')
    expect(result.materials.map(m => m.name)).toEqual(['报名表', '推荐信', '证书'])
    expect(save(draft).tasks[0].materials.map(m => m.name)).toEqual(['报名表'])
  })

  it.each(['无需提交申请书和（成绩单或奖状，二选一）。', '学院统一提交申请书和（成绩单或奖状，二选一）。', '推荐信和证书任选其一。'])('不凭材料名新增学生任务 %s', body => {
    expect(open(body).tasks).toEqual([])
  })

  it('不把格式、备注和跨段的选项混入报名表', () => {
    const { result } = open('请提交PDF或DOC格式的报名表。\n\n推荐信和证书任选其一。')
    expect(result.materials).toMatchObject([{ name: '报名表', required: true, formatRequirements: ['PDF', 'DOC'] }])
    expect(result.ambiguities.filter(a => a.field === '材料选择')).toEqual([])
  })
})
