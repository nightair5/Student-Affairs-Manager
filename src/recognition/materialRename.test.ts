import { describe, expect, it } from 'vitest'
import { CapturePersistenceService } from '../domain/v2/capture'
import { commitDomainPlan } from '../domain/v2/domainCommit'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import { inspectMaterialRename, resolveMaterialRename } from './materialRename'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewFacts'
import { updateReviewItem } from './reviewEdits'
import { buildReviewPlan, reviewDraft, reviewPlanInput, toggleReviewMaterial } from './reviewState'

const now = '2026-03-08T00:00:00.000Z'
const notice = '请于4月12日17点前在教务系统上传访谈记录表。访谈记录表格式为PDF。'

async function open(rawText = notice) {
  const store = new MemoryWorkspaceRecordStore()
  const repository = new CanonicalWorkspaceRepository(store)
  await repository.save({
    schemaVersion: 8, workspace: { id: 'local', title: '材料核对', createdAt: now, updatedAt: now },
    settings: { defaultTimezone: 'Asia/Shanghai', locale: 'zh-CN' },
    sources: [], sourceVersions: [], recognitionRuns: [], extractionDrafts: [], projects: [], milestones: [],
    workPackages: [], tasks: [], materials: [], timePoints: [], events: [], evidenceRefs: [], changeProposals: [],
    historyRecords: [], reminderRecords: [], preferences: { onboardingCompletedAt: null }, migrationMetadata: [], savedAt: now,
  })
  await new CapturePersistenceService(repository).captureAndRecognize({
    operationId: 'edit', sourceType: 'text', title: '通知', rawText, provider: 'local-rules',
    modelName: null, promptVersion: null, pipelineVersion: 'local', now,
  }, async () => buildLocalRecognition({
    content: rawText, sourceType: 'text', sourceTitle: '通知', projects: [],
    referenceTime: new Date(now), timezone: 'Asia/Shanghai',
  }))
  const workspace = (await repository.load())!
  const view = workspaceV8ToLegacyView(workspace)
  const draft = reviewDraft(view.drafts[0], workspace.extractionDrafts[0])
  async function save(changed: typeof draft) {
    await repository.transaction(current => mergeLegacyViewIntoWorkspaceV8(current, { ...view, drafts: [changed] }))
    const pending = (await new CanonicalWorkspaceRepository(store).load())!
    const restored = reviewDraft(workspaceV8ToLegacyView(pending).drafts[0], pending.extractionDrafts[0])
    expect(restored.items[0].history).toEqual(changed.items[0].history)
    const input = reviewPlanInput(restored, [])
    expect(input.error).toBe('')
    const plan = buildReviewPlan(pending, draft.id, input.selection!)
    const saved = await commitDomainPlan(repository, plan, now)
    expect(await commitDomainPlan(repository, plan, now)).toEqual(saved)
    expect(await new CanonicalWorkspaceRepository(store).load()).toEqual(saved)
    return saved
  }
  return { draft, id: draft.items[0].id, result: draft.recognitionResult!, save }
}

describe('区分原件改名与换成新材料', () => {
  it.each(['rename', 'replace'] as const)('原名的子串也要询问，按决定读回渠道、要求与依据 %s', async decision => {
    const { draft, id, result, save } = await open()
    const old = result.materials[0]
    expect(old).toMatchObject({ name: '访谈记录表', submissionChannel: '教务系统', formatRequirements: ['PDF'] })
    const before = structuredClone(draft)
    const names = ['访谈记录']
    const check = inspectMaterialRename(draft, id, names)
    expect(check).toMatchObject({ tempId: old.tempId, oldName: old.name, newName: names[0], submissionChannel: '教务系统' })
    const edited = resolveMaterialRename(draft, id, names, decision, now, check)
    expect(draft).toEqual(before)
    expect(edited.items[0].history).toHaveLength(1)
    expect(edited.items[0].history![0].field).toContain(decision === 'rename' ? '改名' : '替换')
    const saved = await save(edited)
    expect(saved.materials).toHaveLength(1)
    const material = saved.materials[0]
    expect(material.name).toBe('访谈记录')
    expect(material.deadlineTimePointId).toBe(saved.timePoints[0].id)
    expect(saved.timePoints[0].relatedMaterialIds).toEqual([material.id])
    if (decision === 'rename') {
      expect(material).toMatchObject({ submissionChannel: '教务系统', formatRequirements: ['PDF'],
        legacyData: { recognitionTempId: old.tempId, evidenceIds: old.evidenceIds } })
    } else {
      expect(material).toMatchObject({ submissionChannel: null, formatRequirements: [], namingRequirements: [],
        quantity: null, legacyData: { evidenceIds: [] } })
      expect(material.legacyData?.recognitionTempId).not.toBe(old.tempId)
    }
  })

  it('仅有命名、数量或原始依据时也核对，明确替换后均不沿用', async () => {
    const { draft, id, result, save } = await open('请交报告。')
    expect(inspectMaterialRename(draft, id, ['新文件'])).toBeDefined()
    Object.assign(result.materials[0], { evidenceIds: [], namingRequirements: ['学号'], quantity: 2 })
    expect(inspectMaterialRename(draft, id, ['新文件'])).toMatchObject({ namingRequirements: ['学号'], quantity: 2 })
    const renamed = resolveMaterialRename(draft, id, ['新文件'], 'rename')
    expect(renamed.recognitionResult!.materials[0]).toMatchObject({ name: '新文件', namingRequirements: ['学号'], quantity: 2 })
    const changed = resolveMaterialRename(draft, id, ['新文件'], 'replace')
    expect(changed.recognitionResult!.materials[0]).toMatchObject({ name: '新文件', namingRequirements: [], quantity: null })
    expect(inspectMaterialRename(changed, id, ['再次修改'])).toBeUndefined()
    expect((await save(changed)).materials[0]).toMatchObject({ name: '新文件', namingRequirements: [], quantity: null })
  })

  it('同名但标识已变、要求改变、已确认、已归档或超限时不采用旧决定', async () => {
    const { draft, id, result } = await open()
    const names = ['确认单']
    const check = inspectMaterialRename(draft, id, names)
    const apply = (current = draft) => resolveMaterialRename(current, id, names, 'replace', now, check)
    const confirmed = { ...draft, items: [{ ...draft.items[0], status: '已确认' as const }] }
    const archived = { ...draft, workflowStatus: 'archived' as const }
    expect(apply(confirmed)).toBe(confirmed)
    expect(apply(archived)).toBe(archived)
    expect(resolveMaterialRename(draft, id, ['表'.repeat(101)], 'replace')).toBe(draft)
    result.materials[0].quantity = 3
    expect(apply()).toBe(draft)
    result.materials[0].quantity = null
    result.materials[0].tempId = 'other'
    result.standaloneTasks[0].materialTempIds = ['other']
    expect(apply()).toBe(draft)
  })

  it('不凭材料名修改缺失任务关联或错误复用的标识', async () => {
    const { draft, id, result } = await open()
    const old = result.materials[0]
    const task = tasksOf(result)[0]
    const names = ['替换附件']
    const check = inspectMaterialRename(draft, id, names)
    task.materialTempIds = []
    expect(resolveMaterialRename(draft, id, names, 'rename', now, check)).toBe(draft)
    task.materialTempIds = [old.tempId]
    result.materials.push({ ...old, name: '同标识的另一份材料' })
    expect(resolveMaterialRename(draft, id, names, 'replace', now, check)).toBe(draft)
  })

  it('新增、移除、换选和未选的可选件不触发原件改名', async () => {
    const { draft, id, result } = await open('请提交申请书和（成绩单或奖状，二选一）。')
    expect(inspectMaterialRename(draft, id, ['申请书', '另附材料'])).toBeUndefined()
    expect(inspectMaterialRename(draft, id, [])).toBeUndefined()
    const chosen = toggleReviewMaterial(draft, result.materials[1].tempId, true)
    expect(inspectMaterialRename(chosen, id, ['申请书', '奖状'])).toBeUndefined()
    expect(inspectMaterialRename(chosen, id, ['申请书', '手填材料'])).toBeUndefined()
    const edited = resolveMaterialRename(chosen, id, ['报名表', '成绩单'], 'replace')
    expect(edited.recognitionResult!.materials.filter(m => !m.required)).toEqual(chosen.recognitionResult!.materials.filter(m => !m.required))
    expect(reviewPlanInput(edited, []).error).toBe('')
    const manual = updateReviewItem(draft, id, { materials: ['申请书', '附页'] })
    expect(inspectMaterialRename(manual, id, ['申请书', '补充页'])).toBeUndefined()
  })

  it('保留未选可选件，主动选择后仅改名不改变必需性', async () => {
    const { draft, result, id } = await open('请于4月8日前提交报名表，若使用校外数据，另附授权书。')
    const optional = result.materials.find(m => m.name === '授权书')!
    expect(optional).toMatchObject({ required: false, selected: false })
    const changed = resolveMaterialRename(draft, id, ['申请书'], 'replace')
    expect(changed.recognitionResult?.materials).toContainEqual(optional)
    const selected = toggleReviewMaterial(draft, optional.tempId, true)
    const replaced = resolveMaterialRename(selected, id, ['报名表', '证明信'], 'replace')
    expect(replaced.recognitionResult!.materials.find(m => m.name === '证明信')).toMatchObject({
      required: false, selected: true, evidenceIds: [],
    })
    const renamed = resolveMaterialRename(selected, id, ['报名表', '签章授权书'], 'rename')
    expect(renamed.recognitionResult!.materials.find(m => m.tempId === optional.tempId)).toMatchObject({
      name: '签章授权书', required: false, selected: true,
    })
  })

  it('共享件无法在容量内隔离时保留完整草稿', async () => {
    const { draft, result, id } = await open('4月8日17点提交报名表。4月9日17点上传授权书。')
    const [first, second] = tasksOf(result)
    const old = result.materials[0]
    second.materialTempIds.push(first.materialTempIds[0])
    old.relatedTaskTempIds.push(second.tempId)
    while (result.materials.length < 60) result.materials.push({
      ...old, tempId: 'other-' + result.materials.length, name: '可选附件' + result.materials.length, required: false, selected: false,
    })
    expect(inspectMaterialRename(draft, id, ['新文件'])).toBeDefined()
    for (const decision of ['rename', 'replace'] as const) {
      expect(resolveMaterialRename(draft, id, ['新文件'], decision)).toBe(draft)
    }
  })

  it.each(['rename', 'replace'] as const)('共享材料与另一任务的原有附件不被覆盖 %s', async decision => {
    const { draft, id, result, save } = await open(notice + '请于4月13日前提交申请表。')
    const [first, second] = tasksOf(result)
    second.materialTempIds.push(first.materialTempIds[0])
    const old = result.materials[0]
    old.relatedTaskTempIds.push(second.tempId)
    draft.items[1].suggestion.materials.push(old.name)
    result.timePoints[1].relatedMaterialTempIds.push(old.tempId)
    const edited = resolveMaterialRename(draft, id, ['确认单'], decision)
    expect(edited.items[1]).toEqual(draft.items[1])
    expect(edited.recognitionResult!.materials.find(m => m.tempId === old.tempId))
      .toEqual({ ...old, relatedTaskTempIds: [second.tempId] })
    const saved = await save(edited)
    const [left, right] = workspaceV8ToLegacyView(saved).tasks
    expect(left.materials.map(m => m.name)).toEqual(['确认单'])
    expect(right.materials.map(m => m.name).sort()).toEqual(['申请表', '访谈记录表'].sort())
  })
})
