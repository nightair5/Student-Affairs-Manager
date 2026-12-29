import { describe, expect, it } from 'vitest'
import { applyDomainCommitPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import type { WorkspaceV8 } from '../domain/v2/types'
import type { ExtractionDraft } from '../types'
import { buildLocalRecognition } from './pipeline'
import { updateReviewItem } from './reviewEdits'
import { setReviewMaterial, setTaskSelection } from './reviewMaterials'
import { tasksOf } from './reviewSelection'
import { buildReviewPlan, reviewDraft, reviewPlanInput } from './reviewState'
import type { RecognitionResult } from './types'

const now = '2026-03-08T00:00:00.000Z'
const later = '2026-03-09T08:30:00.000Z'
const notice = '请于4月8日前提交报名表和授权书。'

function read(workspace: WorkspaceV8) {
  const view = workspaceV8ToLegacyView(workspace)
  return reviewDraft(view.drafts[0], workspace.extractionDrafts[0])
}

function prepare(content = notice, configure?: (result: RecognitionResult) => void) {
  const result = buildLocalRecognition({
    sourceType: 'text', sourceTitle: '手动粘贴消息', content, projects: [],
    referenceTime: new Date(now), timezone: 'Asia/Shanghai',
  })
  configure?.(result)
  const base = createGoldenWorkspaceV8()
  const workspace: WorkspaceV8 = {
    ...base,
    sources: base.sources.map(source => ({ ...source, status: 'needs_review' })),
    sourceVersions: base.sourceVersions.map(version => ({ ...version, rawText: content })),
    extractionDrafts: [{
      id: 'review', recognitionRunId: base.recognitionRuns[0].id, status: 'needs_review', result,
      acceptedEntityTempIds: [], rejectedEntityTempIds: [], commitOperationIds: [], createdAt: now, updatedAt: now,
    }],
    projects: [], milestones: [], workPackages: [], tasks: [], materials: [], timePoints: [],
    events: [], evidenceRefs: [], historyRecords: [], reminderRecords: [],
  }
  const draft = read(workspace)
  return { workspace, draft, result, itemId: draft.items[0].id }
}

function save(workspace: WorkspaceV8, draft: ExtractionDraft) {
  return mergeLegacyViewIntoWorkspaceV8(workspace, { ...workspaceV8ToLegacyView(workspace), drafts: [draft] })
}

function confirm(workspace: WorkspaceV8, itemId?: string) {
  const draft = read(workspace)
  const input = reviewPlanInput(draft, [], itemId)
  expect(input.error).toBe('')
  const plan = buildReviewPlan(workspace, draft.id, input.selection!)
  const saved = applyDomainCommitPlan(workspace, plan, later)
  expect(applyDomainCommitPlan(saved, plan, later)).toBe(saved)
  return saved
}

describe('remembering explicit material selections in a review draft', () => {
  it.each([notice, '如已报名，' + notice])('keeps an unchecked required material unchecked across task toggles and reload in %s', content => {
    const { workspace, draft, itemId, result } = prepare(content)
    const original = structuredClone(draft)
    const id = result.materials[1].tempId
    const enabled = setTaskSelection(draft, itemId, true, now)
    expect(enabled.items[0].suggestion.materials).toEqual(['报名表', '授权书'])
    const edited = setReviewMaterial(enabled, id, false, later)
    expect(setReviewMaterial(edited, id, false, later)).toBe(edited)
    expect(edited.items[0].suggestion.materials).toEqual(['报名表'])
    expect(edited.recognitionResult?.materials[1]).toMatchObject({ required: true, selected: false })
    const saved = save(workspace, edited)
    const disabled = setTaskSelection(read(saved), itemId, false, later)
    const restored = read(save(saved, disabled))
    const selected = setTaskSelection(restored, itemId, true, later)
    expect(selected.items[0].suggestion.materials).toEqual(['报名表'])
    const committed = confirm(save(saved, selected))
    expect(workspaceV8ToLegacyView(committed).tasks[0].materials.map(entry => entry.name)).toEqual(['报名表'])
    const history = read(committed).items[0].history!
    const changes = history.filter(entry => entry.field === '材料选择')
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ actor: 'user', changedAt: later, entityId: itemId })
    expect(JSON.parse(changes[0].before)).toMatchObject({ tempId: id, selected: true })
    expect(JSON.parse(changes[0].after)).toMatchObject({ tempId: id, selected: false })
    expect(history.filter(entry => entry.field === '任务选择').length).toBeGreaterThanOrEqual(2)
    expect(draft).toEqual(original)
  })

  it('distinguishes two materials with the same name by ID, preserving the label as long as one is selected', () => {
    const { workspace, draft, result, itemId } = prepare(notice, r => {
      r.materials[1].name = r.materials[0].name
      r.materials[1].submissionChannel = '纸质版'
    })
    const [first, second] = result.materials
    const onlySecond = setReviewMaterial(draft, first.tempId, false, now)
    expect(onlySecond.items[0].suggestion.materials).toEqual([second.name])
    expect(reviewPlanInput(onlySecond, []).selection?.materialTempIds).toEqual([second.tempId])
    const neither = setReviewMaterial(onlySecond, second.tempId, false, now)
    expect(neither.items[0].suggestion.materials).toEqual([])
    const onlyFirst = setReviewMaterial(neither, first.tempId, true, now)
    const restored = setTaskSelection(setTaskSelection(onlyFirst, itemId, false), itemId, true)
    const committed = confirm(save(workspace, restored))
    expect(committed.materials.map(entry => entry.id)).toEqual(['material:review:' + first.tempId])
    expect(read(committed).items[0].history?.filter(entry => entry.field === '材料选择')).toHaveLength(3)
  })

  it.each([notice, '如已报名，' + notice])('respects a saved partial choice from before history was recorded in %s', content => {
    const { workspace, draft, result, itemId } = prepare(content)
    const active = setTaskSelection(draft, itemId, true, now)
    const changed = setReviewMaterial(active, result.materials[1].tempId, false, now)
    const legacy = setTaskSelection(changed, itemId, false, now)
    legacy.items[0].history = []
    const restored = read(save(workspace, legacy))
    const activated = setTaskSelection(restored, itemId, true, later)
    expect(activated.items[0].suggestion.materials).toEqual(['报名表'])
    expect(activated.recognitionResult?.materials[1].selected).toBe(false)
  })

  it('leaves optional attachments off until deliberately selected and retains user edits', () => {
    const { workspace, draft, result, itemId } = prepare('请于4月8日前提交报名表。使用校外数据的同学还要随表附授权书。')
    const extra = result.materials.find(entry => entry.name === '授权书')!
    expect(extra.required).toBe(false)
    const edited = updateReviewItem(draft, itemId, { title: '提交修改版报名表', materials: ['报名表', '个人简历'] }, undefined, now)
    const initial = setTaskSelection(setTaskSelection(edited, itemId, false), itemId, true)
    expect(initial.items[0].suggestion.materials).toEqual(['报名表', '个人简历'])
    const chosen = setReviewMaterial(initial, extra.tempId, true, later)
    const restored = setTaskSelection(setTaskSelection(chosen, itemId, false), itemId, true)
    expect(restored.items[0].suggestion.materials).toEqual(['报名表', '个人简历', '授权书'])
    const committed = confirm(save(workspace, restored))
    expect(committed.tasks[0].title).toBe('提交修改版报名表')
    expect(committed.materials.map(entry => entry.name).sort()).toEqual(['报名表', '个人简历', '授权书'].sort())
    expect(read(committed).items[0].history?.[0]).toEqual(edited.items[0].history?.[0])
  })

  it('updates pending owners of a shared material while protecting the first committed task and material', () => {
    const { workspace, draft, result } = prepare('4月8日前提交报名表。4月9日前上传授权书。', r => {
      const [first, second] = tasksOf(r)
      second.materialTempIds.push(first.materialTempIds[0])
      r.materials[0].relatedTaskTempIds.push(second.tempId)
    })
    const id = result.materials[0].tempId
    const unchecked = setReviewMaterial(draft, id, false, later)
    expect(unchecked.items.map(item => item.suggestion.materials)).toEqual([[], ['授权书']])
    const first = confirm(workspace, draft.items[0].id)
    const after = read(first)
    const edited = setReviewMaterial(after, id, false, later)
    expect(edited.items[0]).toBe(after.items[0])
    expect(edited.items[1].suggestion.materials).toEqual(['授权书'])
    const pending = save(first, edited)
    const final = confirm(pending)
    expect(final.tasks[0]).toEqual(pending.tasks[0])
    expect(final.materials[0]).toEqual(pending.materials[0])
    expect(workspaceV8ToLegacyView(final).tasks.map(task => task.materials.map(m => m.name))).toEqual([['报名表'], ['授权书']])
    expect(read(final).items[0].history).toEqual(after.items[0].history)
  })

  it('rejects stale changes and ignores inactive, rejected, archived and confirmed owners', () => {
    const { workspace, draft, itemId, result } = prepare()
    const id = result.materials[0].tempId
    expect(setReviewMaterial(draft, 'missing', false)).toBe(draft)
    expect(setTaskSelection(draft, 'missing', false)).toBe(draft)
    const disabled = setTaskSelection(draft, itemId, false)
    expect(setReviewMaterial(disabled, id, false)).toBe(disabled)
    const archived = { ...draft, workflowStatus: 'archived' as const }
    const rejected = updateReviewItem(draft, itemId, {}, '已拒绝')
    const committed = read(confirm(workspace))
    for (const closed of [archived, rejected, committed]) {
      expect(setReviewMaterial(closed, id, false)).toBe(closed)
      expect(setTaskSelection(closed, itemId, false)).toBe(closed)
    }
  })
})

describe('自愿交件的唯一直接材料', () => {
  const upload = '自愿上传授权书至教务系统。'
  const first = '请于4月7日前填写报名表，4月12日10点前交到学院办公室。'
  it.each([false, true])('首次主动选中时保留唯一对象和渠道，分批 %s', split => {
    const { workspace, result } = prepare(first + upload)
    const source = structuredClone(result)
    const partial = split ? confirm(workspace) : workspace
    expect(partial.tasks).toHaveLength(split ? 2 : 0)
    expect(partial.materials).toHaveLength(split ? 2 : 0)
    const draft = read(partial)
    const item = draft.items[2]
    expect(item.selected).toBe(false)
    expect(item.suggestion.materials).toEqual([])
    const active = setTaskSelection(draft, item.id, true, later)
    expect(active.items[2].suggestion.materials).toEqual(['授权书'])
    expect(active.items[2].history?.slice(-2)).toMatchObject([
      { field: '任务选择', actor: 'user' }, { field: '材料选择', actor: 'system' },
    ])
    expect(active.recognitionResult?.materials[2]).toMatchObject({
      selected: true, required: false, name: '授权书', submissionChannel: '教务系统',
    })
    expect(active.recognitionResult?.timePoints).toEqual(draft.recognitionResult?.timePoints)
    expect(reviewPlanInput(active, [], item.id).selection?.materialTempIds).toEqual([result.materials[2].tempId])
    const pending = save(partial, active)
    expect(read(pending).items[2].suggestion.materials).toEqual(['授权书'])
    const final = confirm(pending)
    expect(final.tasks.map(t => t.title)).toEqual(['填写报名表', '交报名表', '上传授权书'])
    expect(final.materials).toHaveLength(3)
    expect(final.materials[2]).toMatchObject({
      name: '授权书', required: false, submissionChannel: '教务系统', relatedTaskIds: [final.tasks[2].id],
    })
    expect(final.timePoints).toHaveLength(2)
    expect(result).toEqual(source)
  })
  it('允许主动去掉授权书，刷新、关闭再重开任务也不会恢复', () => {
    const { workspace, draft, result, itemId } = prepare(upload)
    const active = setTaskSelection(draft, itemId, true, now)
    const edited = setReviewMaterial(active, result.materials[0].tempId, false, later)
    expect(edited.items[0].history?.at(-1)).toMatchObject({ field: '材料选择', actor: 'user' })
    const off = setTaskSelection(read(save(workspace, edited)), itemId, false, later)
    const on = setTaskSelection(read(save(workspace, off)), itemId, true, later)
    expect(on.items[0].suggestion.materials).toEqual([])
    expect(on.recognitionResult?.materials[0].selected).toBe(false)
    const final = confirm(save(workspace, on))
    expect(final.tasks).toHaveLength(1)
    expect(final.materials).toEqual([])
  })
  it('采用交件动作后仍需另选截止时间', () => {
    const { draft, result, itemId } = prepare('自愿于4月12日17点前上传授权书至教务系统。')
    const active = setTaskSelection(draft, itemId, true, later)
    expect(active.items[0].suggestion.materials).toEqual(['授权书'])
    expect(active.recognitionResult?.timePoints[0].selected).toBe(false)
    expect(reviewPlanInput(active, []).deadlineChoiceId).toBe(result.timePoints[0].tempId)
  })
  it.each(['shared', 'duplicate', 'two', 'renamed', 'missing', 'foreign', 'uncertain', 'optional attachment'])(
    '非单一直接对象保持原选择 %s', kind => {
      const { draft, itemId } = prepare(upload, r => {
        const [task] = tasksOf(r)
        const [file] = r.materials
        if (kind === 'shared') file.relatedTaskTempIds.push('elsewhere')
        if (kind === 'duplicate') r.materials.push({ ...file })
        if (kind === 'renamed') task.actionObject = '成绩单'
        if (kind === 'missing') task.materialTempIds = []
        if (kind === 'foreign') task.materialTempIds = ['another-id']
        if (kind === 'uncertain') task.inferenceLevel = 'strong_inference'
        if (kind === 'two' || kind === 'optional attachment') {
          r.materials.push({ ...file, tempId: 'other', name: kind === 'two' ? file.name : '成绩单' })
          task.materialTempIds.push('other')
        }
      })
      const active = setTaskSelection(draft, itemId, true, later)
      expect(active.recognitionResult?.materials.every(m => !m.selected)).toBe(true)
      expect(active.items[0].suggestion.materials).toEqual([])
    })
  it('已经改过材料时不替学生复原原始对象', () => {
    const { draft, itemId } = prepare(upload)
    const changed = updateReviewItem(draft, itemId, { materials: ['学生自己的清单'] })
    const active = setTaskSelection(changed, itemId, true, later)
    expect(active.items[0].suggestion.materials).toEqual(['学生自己的清单'])
    expect(active.recognitionResult?.materials.find(m => m.name === '授权书')?.selected).not.toBe(true)
  })
})

describe('分开确认选交任务、材料和时间', () => {
  it('首批只建必交项，主动采用选交材料和时限后才另行加入', () => {
    const { workspace, draft, result } = prepare('请于4月7日12点前提交申请书，选交成绩单截止4月20日17点。')
    expect(draft.items.map(item => item.selected)).toEqual([true, false])
    expect(result.materials).toMatchObject([
      { name: '申请书', required: true, selected: true },
      { name: '成绩单', required: false, selected: false },
    ])
    const partial = confirm(workspace)
    expect(partial.tasks.map(t => t.title)).toEqual(['提交申请书'])
    expect(partial.materials.map(m => m.name)).toEqual(['申请书'])
    expect(partial.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-07T12:00:00+08:00'])
    const restored = read(partial)
    const second = restored.items.find(item => item.status === '待确认')!
    const active = setTaskSelection(restored, second.id, true)
    const material = active.recognitionResult!.materials.find(m => m.name === '成绩单')!
    const chosen = setReviewMaterial(active, material.tempId, true)
    const date = chosen.recognitionResult!.timePoints.find(p => p.relatedMaterialTempIds.includes(material.tempId))!
    expect(date.selected).toBe(false)
    expect(reviewPlanInput(chosen, [], second.id).deadlineChoiceId).toBe(date.tempId)
    date.selected = true
    const saved = confirm(save(partial, chosen), second.id)
    expect(saved.tasks.map(t => t.title)).toEqual(['提交申请书', '交成绩单'])
    expect(saved.materials[1]).toMatchObject({ name: '成绩单', required: false, relatedTaskIds: [saved.tasks[1].id] })
    expect(saved.timePoints[1]).toMatchObject({ normalizedValue: '2026-04-20T17:00:00+08:00',
      relatedTaskIds: [saved.tasks[1].id], relatedMaterialIds: [saved.materials[1].id] })
  })
})

describe('分开确认省略提交动作的材料', () => {
  it('首项不带入另一份材料的日期，恢复后明确选中第二项及其时间再提交', () => {
    const { workspace, draft } = prepare('请提交报名表，成绩单截止4月20日。')
    expect(draft.items.map(item => item.selected)).toEqual([true, false])
    const partial = confirm(workspace)
    expect(partial.tasks).toMatchObject([{ title: '提交报名表' }])
    expect(partial.materials).toMatchObject([{ name: '报名表' }])
    expect(partial.timePoints).toEqual([])
    const restored = read(partial)
    const second = restored.items.find(item => item.status === '待确认')!
    expect(second.suggestion.title).toBe('提交成绩单')
    const enabled = setTaskSelection(restored, second.id, true, later)
    const date = enabled.recognitionResult!.timePoints[0]
    expect(reviewPlanInput(enabled, [], second.id).deadlineChoiceId).toBe(date.tempId)
    date.selected = true
    const saved = confirm(save(partial, enabled), second.id)
    expect(saved.tasks).toMatchObject([{ title: '提交报名表' }, { title: '提交成绩单' }])
    expect(saved.materials).toMatchObject([{ name: '报名表' }, { name: '成绩单' }])
    expect(saved.timePoints).toMatchObject([{ normalizedValue: '2026-04-20',
      relatedTaskIds: [saved.tasks[1].id], relatedMaterialIds: [saved.materials[1].id] }])
  })
})

describe('清单中的日期逆序列出', () => {
  it.each([0, 1])('先确认第 %i 项，刷新后只补另一份材料及其对应日期', first => {
    const { workspace, draft } = prepare('请在课程系统上传调研报告和海报，海报截止2027年1月25日17点，调研报告截止2027年1月19日12点。')
    const names = ['调研报告', '海报']
    const deadlines = ['2027-01-19T12:00:00+08:00', '2027-01-25T17:00:00+08:00']
    const partial = confirm(workspace, draft.items[first].id)
    const remaining = read(partial).items.filter(item => item.status === '待确认')
    expect(partial.tasks).toHaveLength(1)
    expect(partial.materials).toHaveLength(1)
    expect(partial.timePoints).toMatchObject([{ normalizedValue: deadlines[first] }])
    expect(remaining).toHaveLength(1)
    const saved = confirm(partial, remaining[0].id)
    expect(saved.tasks).toHaveLength(2)
    expect(saved.materials).toHaveLength(2)
    expect(saved.timePoints).toHaveLength(2)
    for (const [i, name] of names.entries()) {
      const task = saved.tasks.find(t => t.title === '上传' + name)!
      const file = saved.materials.find(m => m.name === name)!
      expect(file).toMatchObject({ submissionChannel: '课程系统', relatedTaskIds: [task.id] })
      expect(saved.timePoints.find(t => t.normalizedValue === deadlines[i])).toMatchObject({
        relatedTaskIds: [task.id], relatedMaterialIds: [file.id],
      })
    }
  })
})

describe('相同标题和截止时间的两份材料', () => {
  const content = '明天16点前在教务系统交报告，另于明天16点前在学院办公室交报告。'
  it.each([0, 1])('先确认第 %i 项，刷新后只保存各自渠道且重复操作不翻倍', first => {
    const { workspace, draft } = prepare(content, r => { r.materials.reverse() })
    const expected = ['教务系统', '学院办公室']
    const partial = confirm(workspace, draft.items[first].id)
    expect(partial.tasks).toHaveLength(1)
    expect(partial.materials).toMatchObject([
      { submissionChannel: expected[first], relatedTaskIds: [partial.tasks[0].id] },
    ])
    const reopened = read(partial)
    const remaining = reopened.items.filter(item => item.status === '待确认')
    expect(remaining).toHaveLength(1)
    expect(remaining[0].suggestion.id).toBe(draft.items[1 - first].suggestion.id)
    const full = confirm(partial, remaining[0].id)
    expect(full.tasks).toHaveLength(2)
    expect(full.materials).toHaveLength(2)
    expect(full.timePoints).toHaveLength(2)
    for (const [index, task] of full.tasks.entries()) {
      expect(full.materials.filter(m => m.relatedTaskIds.includes(task.id)).map(m => m.submissionChannel))
        .toEqual([expected[index === 0 ? first : 1 - first]])
      expect(full.timePoints.filter(t => t.relatedTaskIds.includes(task.id))).toHaveLength(1)
    }
  })
})

describe('确认时区分已取消勾选的明确截止和需要补填的日期', () => {
  it.each([undefined, 'single'])('选回可选任务时能定位现有日期，仍需主动确认 %s', mode => {
    const { workspace, draft, itemId } = prepare('请于明天17点前提交研究综述，研究综述可不交。')
    const enabled = setTaskSelection(draft, itemId, true, later)
    const restored = read(save(workspace, enabled))
    const entry = restored.recognitionResult!.timePoints[0]
    const before = structuredClone(restored)
    const check = () => reviewPlanInput(restored, [], mode ? itemId : undefined)
    expect(check()).toMatchObject({ deadlineChoiceId: entry.tempId, error: expect.stringMatching(/勾选.*提交研究综述.*截止时间/u) })
    expect(check().selection).toBeUndefined()
    expect(restored).toEqual(before)
    expect(entry.selected).toBe(false)
    entry.selected = true
    expect(check().error).toBe('')
    expect(check().selection?.timePointTempIds).toEqual([entry.tempId])
  })

  it('定位到发生问题的具体任务，未选任务不阻塞其他任务', () => {
    const { draft, result } = prepare('明天15点前提交登记表。后天17点前上传课程报告。', r => { r.timePoints[1].selected = false })
    expect(reviewPlanInput(draft, [])).toMatchObject({
      deadlineChoiceId: result.timePoints[1].tempId, error: expect.stringContaining('上传课程报告'),
    })
    expect(reviewPlanInput(draft, [], draft.items[0].id).error).toBe('')
    const other = setTaskSelection(draft, draft.items[1].id, false)
    expect(reviewPlanInput(other, []).error).toBe('')
  })

  it.each(['missing', 'uncertain', 'conflicting'])('不引导用户直接接受未核实的日期 %s', kind => {
    const { draft } = prepare(notice, r => {
      const first = r.timePoints[0]
      first.selected = false
      if (kind === 'missing') first.normalizedValue = null
      if (kind === 'uncertain') first.needsConfirmation = true
      if (kind === 'conflicting') {
        const second = { ...first, tempId: 'other-time', normalizedValue: '2026-04-10' }
        tasksOf(r)[0].timePointTempIds.push(second.tempId)
        r.timePoints.push(second)
      }
    })
    const check = reviewPlanInput(draft, [])
    expect(check.error).toContain('请编辑')
    expect(check).not.toHaveProperty('deadlineChoiceId')
    expect(check.selection).toBeUndefined()
  })
})
