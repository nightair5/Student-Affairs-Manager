import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CapturePersistenceService } from '../domain/v2/capture'
import { commitDomainPlan } from '../domain/v2/domainCommit'
import { mergeLegacyViewIntoWorkspaceV8, workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import type { WorkspaceV8 } from '../domain/v2/types'
import { confirmedMaterialRequirements } from '../lib/materialRequirements'
import { setReviewMaterial } from '../recognition/reviewMaterials'
import { resolveMaterialRename } from '../recognition/materialRename'
import { buildLocalRecognition } from '../recognition/pipeline'
import { buildReviewPlan, reviewDraft, reviewPlanInput } from '../recognition/reviewState'
import { TaskDetailPanel } from './TaskDetailPanel'

const now = '2026-03-08T00:00:00.000Z'
const notice = '请于2027年2月26日17点前提交课程心得。课程心得格式为PDF。课程心得命名为学号加姓名。'

async function save(rawText: string, change?: 'rename' | 'replace', include?: string) {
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
    operationId: 'display', sourceType: 'text', title: '通知', rawText, provider: 'local-rules',
    modelName: null, promptVersion: null, pipelineVersion: 'local', now,
  }, async () => buildLocalRecognition({
    content: rawText, sourceType: 'text', sourceTitle: '通知', projects: [],
    referenceTime: new Date(now), timezone: 'Asia/Shanghai',
  }))
  const initial = (await repository.load())!
  const view = workspaceV8ToLegacyView(initial)
  const draft = reviewDraft(view.drafts[0], initial.extractionDrafts[0])
  const chosen = include && draft.recognitionResult?.materials.find(m => m.name === include)
  const edited = chosen ? setReviewMaterial(draft, chosen.tempId, true, now) : change ? resolveMaterialRename(draft, draft.items[0].id, ['更正附件'], change, now) : draft
  const workspace = mergeLegacyViewIntoWorkspaceV8(initial, { ...view, drafts: [edited] })
  await repository.save(workspace)
  const input = reviewPlanInput(edited, [])
  expect(input.error).toBe('')
  await commitDomainPlan(repository, buildReviewPlan(workspace, draft.id, input.selection!), now)
  return (await new CanonicalWorkspaceRepository(store).load())!
}

function render(workspace: WorkspaceV8, requirementsByMaterial = confirmedMaterialRequirements(workspace), taskIndex = 0) {
  const { tasks, sources } = workspaceV8ToLegacyView(workspace)
  const channelsByMaterial = new Map(workspace.materials.flatMap(m => m.submissionChannel ? [[m.id, m.submissionChannel] as const] : []))
  const html = renderToStaticMarkup(createElement(TaskDetailPanel, {
    task: tasks[taskIndex], sources, channelsByMaterial, requirementsByMaterial, onClose: () => undefined,
    onComplete: () => undefined, onUpdate: () => undefined, notificationPermission: 'unsupported',
    onRequestNotificationPermission: async () => 'unsupported' as const,
  }))
  expect(html).toContain('来源依据')
  return html.slice(html.indexOf('材料清单'), html.indexOf('提醒设置'))
}

describe('任务详情按已确认材料显示要求', () => {
  it.each(['经导师签字', '签字', '经学院盖章'])('提交详情把签章和文件格式分开，保留原始依据 %s', async requirement => {
    const phrase = '请于4月7日前填写报名表，' + requirement + '后于4月10日前上传至教学平台。报名表格式为PDF。'
    const workspace = await save(phrase)
    const snapshot = structuredClone(workspace)
    const details = confirmedMaterialRequirements(workspace)
    expect(render(workspace, details)).not.toContain('签章要求')
    const row = render(workspace, details, 1)
    expect(row).toContain('签章要求 ' + requirement)
    expect(row).toContain('格式 PDF')
    expect(row).not.toContain('格式 ' + requirement)
    expect(row).toContain('核对材料原文')
    expect(row).toContain(requirement + '后于4月10日前上传至教学平台')
    expect(workspace).toEqual(snapshot)
  })

  it('签章与格式在同一条中，逐字保留选择关系', async () => {
    const workspace = await save(notice)
    const text = '上传PDF或提交导师签字的纸质版'
    workspace.materials[0].formatRequirements = [text]
    const row = render(workspace)
    expect(row).toContain('材料要求 ' + text)
    expect(row).not.toContain('格式 ' + text)
    expect(row).not.toContain('签章要求 ' + text)
  })

  it('多种文件格式仍需核对，手写签名独立显示', async () => {
    const workspace = await save(notice)
    workspace.materials[0].formatRequirements = ['PDF', '手写签名', 'DOCX']
    const row = render(workspace)
    expect(row).toContain('格式涉及 PDF、DOCX（请核对原文）')
    expect(row).toContain('签章要求 手写签名')
    expect(row).not.toContain('格式涉及 PDF、手写签名')
  })

  it('格式数组不增加交件份数或推断组合关系，保留逐字核对入口', async () => {
    const text = '请提交PDF或DOCX格式的课程心得，课程心得截止2027年2月26日17点。'
    const workspace = await save(text)
    const snapshot = structuredClone(workspace)
    const html = render(workspace)
    expect(html.match(/<select/gu)).toHaveLength(1)
    expect(html).toContain('格式涉及 PDF、DOCX（请核对原文）')
    expect(html).toContain('核对材料原文')
    expect(html).toContain('请提交PDF或DOCX格式的课程心得')
    expect(workspace).toEqual(snapshot)
  })

  it('名称中没有格式时单独列明，明确仅改名保留要求，替换不沿用', async () => {
    const workspace = await save(notice)
    expect(workspace.tasks[0].title).toBe('提交课程心得')
    for (const saved of [workspace, await save(notice, 'rename')]) {
      const row = render(saved)
      expect(row).toContain('格式 PDF')
      expect(row).toContain('命名要求 学号加姓名')
      expect(row).toContain('课程心得格式为PDF')
    }
    const replaced = render(await save(notice, 'replace'))
    expect(replaced).toContain('更正附件')
    expect(replaced).not.toMatch(/PDF|命名要求|核对材料原文/u)
  })

  it('按标识区分同名材料，状态更新不丢要求，过期名称或错误归属不展示', async () => {
    const workspace = await save('请于2027年2月26日17点前在教务系统提交课程心得和授权书。课程心得格式为PDF。授权书文件名为学号。')
    const [first, second] = workspace.materials
    second.name = first.name
    second.quantity = 2
    const details = confirmedMaterialRequirements(workspace)
    first.status = 'ready'
    const rows = render(workspace, details).split('</li>')
    expect(rows[0]).toContain('格式 PDF')
    expect(rows[0]).not.toContain('命名要求')
    expect(rows[1]).toContain('命名要求 学号')
    expect(rows[1]).toContain('数量 2')
    expect(rows[1]).not.toContain('格式 PDF')
    for (const row of rows.slice(0, 2)) expect(row).toContain('提交至教务系统')
    const unrelated = structuredClone(workspace)
    unrelated.materials[1].relatedTaskIds = ['another-task']
    expect(render(workspace, confirmedMaterialRequirements(unrelated))).not.toContain('命名要求')
    first.name = '其他材料'
    expect(render(workspace, details)).not.toContain('格式 PDF')
  })

  it('手动选入的条件附件重载后仍可核对，不选不写入', async () => {
    const clause = '使用校外数据的同学还要随报名表附授权书'
    const content = '请于4月7日前提交报名表，提交渠道：学院办公室。请于4月9日前上传调研报告。' + clause + '。'
    const original = await save(content)
    expect(original.materials.some(m => m.name === '授权书')).toBe(false)
    expect(render(original)).not.toContain(clause)
    const workspace = await save(content, undefined, '授权书')
    const file = workspace.materials.find(m => m.name === '授权书')!
    expect(file.required).toBe(false)
    expect(file.submissionChannel).toBe('学院办公室')
    const details = confirmedMaterialRequirements(workspace)
    expect(details.get(file.id)?.quotes).toContain(clause)
    const html = render(workspace)
    expect(html).toContain('请核对适用要求')
    expect(html).toContain('核对材料原文')
    expect(html).toContain(clause)
    expect(html).not.toContain('上传调研报告')
    workspace.sourceVersions[0].rawText = '另一条通知'
    expect(render(workspace)).not.toContain(clause)
  })
  it('选一项的材料不写成自愿，也不显示未选项的独立清单', async () => {
    const workspace = await save('请于4月7日前提交报名表。请随报名表附授权书或承诺书。', undefined, '授权书')
    const html = render(workspace)
    expect(html.match(/<select/gu)).toHaveLength(2)
    expect(html).toContain('核对材料原文')
    expect(html).toContain('授权书或承诺书')
    expect(html).not.toContain('自愿')
  })

  it('不采信其他版本的引文，手工记录按纯文本展示', async () => {
    const workspace = await save(notice)
    for (const ref of workspace.evidenceRefs) ref.sourceVersionId = 'different-version'
    workspace.materials[0].namingRequirements = ['<img src=x>', '<img src=x>']
    const row = render(workspace)
    expect(row).not.toContain('核对材料原文')
    expect(row.match(/&lt;img src=x&gt;/gu)).toHaveLength(1)
    expect(row).not.toContain('<img')
    expect(confirmedMaterialRequirements(null).size).toBe(0)
  })
})
