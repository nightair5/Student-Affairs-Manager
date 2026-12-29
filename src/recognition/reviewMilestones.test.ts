import { confirmedContext } from './confirmedContext'
import { describe, expect, it } from 'vitest'
import { CapturePersistenceService } from '../domain/v2/capture'
import { commitDomainPlan } from '../domain/v2/domainCommit'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import { validateWorkspaceV8 } from '../domain/v2/validators/workspaceValidator'
import { buildLocalRecognition } from './pipeline'
import { buildReviewPlan, reviewDraft, reviewPlanInput } from './reviewState'
import type { RecognitionResult } from './types'

const now = '2026-08-08T09:00:00.000Z'
const shared = '社会实践安排：9月5日前提交调查表；9月10日前上传成绩单；9月15日前提交证明材料；9月18日前上传授权书。'
const sequence = '课程实践项目：请先于9月1日填写报名表，然后于9月5日上传成绩单。请于9月20日提交实践报告。'

function withPackage(result: RecognitionResult) {
  const stage = result.milestones[0]
  stage.workPackages = [{
    tempId: 'bundle', title: '材料整理', objective: stage.objective, order: 1,
    evidenceIds: [...stage.evidenceIds], tasks: stage.tasks,
  }]
  stage.tasks = []
}

async function setup(rawText: string, prepare?: (result: RecognitionResult) => void) {
  const store = new MemoryWorkspaceRecordStore()
  const repo = new CanonicalWorkspaceRepository(store)
  await repo.save({
    schemaVersion: 8, workspace: { id: 'local', title: '匿名回放', createdAt: now, updatedAt: now },
    settings: { defaultTimezone: 'Asia/Shanghai', locale: 'zh-CN' },
    projects: [{ id: 'second', workspaceId: 'local', title: '另一个项目', category: '课程',
      objective: null, status: 'active', version: 1, createdAt: now, updatedAt: now }],
    sources: [], sourceVersions: [], recognitionRuns: [], extractionDrafts: [], milestones: [], workPackages: [],
    tasks: [], materials: [], timePoints: [], events: [], evidenceRefs: [], changeProposals: [], historyRecords: [],
    reminderRecords: [], preferences: { onboardingCompletedAt: null }, migrationMetadata: [], savedAt: now,
  })
  const { handle } = await new CapturePersistenceService(repo).captureAndRecognize({
    operationId: 'sample', sourceType: 'text', title: '匿名项目安排', rawText, provider: 'local-rules',
    modelName: null, promptVersion: null, pipelineVersion: 'test', now,
  }, async () => {
    const result = buildLocalRecognition({
      sourceType: 'text', sourceTitle: '匿名项目安排', content: rawText,
      projects: [], timezone: 'Asia/Shanghai', referenceTime: new Date(now),
    })
    prepare?.(result)
    return result
  })
  async function choose(decision: RecognitionResult['projectMatch']['decision']) {
    await repo.transaction(workspace => {
      const match = workspace.extractionDrafts[0].result!.projectMatch
      match.decision = decision
      match.matchedProjectId = decision === 'existing_project' ? 'second' : null
      return workspace
    })
  }
  async function confirm(index?: number) {
    const current = (await repo.load())!
    const original = structuredClone(current)
    const view = workspaceV8ToLegacyView(current)
    const draft = reviewDraft(view.drafts[0], current.extractionDrafts[0], [], view.events)
    const input = reviewPlanInput(draft, view.events, index === undefined ? undefined : draft.items[index].id)
    expect(input.error).toBe('')
    const plan = buildReviewPlan(current, handle.draftId, input.selection!)
    expect(current).toEqual(original)
    const saved = await commitDomainPlan(repo, plan, now)
    await commitDomainPlan(repo, plan, now)
    const back = (await new CanonicalWorkspaceRepository(store).load())!
    expect(back).toEqual(saved)
    expect(validateWorkspaceV8(back).issues).toEqual([])
    expect(back.extractionDrafts[0].result).toEqual(original.extractionDrafts[0].result)
    return back
  }
  return { choose, confirm, repo }
}

describe('project and stage ownership during incremental confirmation', () => {
  it('uses the existing independent prerequisite for validation without creating its stage', async () => {
    const { choose, confirm } = await setup(sequence)
    await choose('standalone_task')
    const first = await confirm(0)
    expect(first.milestones).toEqual([])
    await choose('new_project')
    const second = await confirm(1)
    expect(second.tasks).toHaveLength(2)
    expect(second.tasks[0]).toEqual(first.tasks[0])
    expect(second.tasks[1].dependencyIds).toEqual([first.tasks[0].id])
    expect(second.milestones).toMatchObject([{ title: '正式提交', id: second.tasks[1].milestoneId }])
    expect(second.timePoints[0]).toEqual(first.timePoints[0])
    const all = await confirm()
    expect(all.tasks).toHaveLength(3)
    expect(all.milestones).toHaveLength(2)
  })

  it('keeps an unselected conditional action out of the committed stage summary and evidence', async () => {
    const { confirm } = await setup('课程项目安排：请于9月5日前提交申请表。已获奖的同学，请于9月7日前提交申请书。请于9月15日前上传报告。')
    const saved = await confirm()
    expect(saved.tasks.map(t => t.title)).toEqual(['提交申请表', '上传报告'])
    const stage = saved.milestones.find(m => m.id === saved.tasks[0].milestoneId)!
    expect(stage.objective ?? '').not.toContain('提交申请书')
    expect(stage.legacyData?.evidenceIds).toEqual(saved.tasks[0].legacyData?.evidenceIds)
    expect(saved.evidenceRefs.some(e => e.quotedText?.includes('申请书'))).toBe(false)
  })

  it('retains the first accepted package and stage without storing a rejected sibling', async () => {
    const { repo, confirm } = await setup(shared, withPackage)
    await repo.transaction(w => {
      const draft = w.extractionDrafts[0]
      draft.rejectedEntityTempIds.push(draft.result!.milestones[0].workPackages[0].tasks[0].tempId)
      return w
    })
    const first = await confirm(1)
    expect(first.tasks.map(t => t.title)).toEqual(['上传成绩单'])
    for (const group of [...first.milestones, ...first.workPackages]) {
      expect(group.objective ?? '').not.toMatch(/调查表|证明材料|授权书/u)
      expect(group.legacyData?.evidenceIds).toEqual(first.tasks[0].legacyData?.evidenceIds)
    }
    expect(first.evidenceRefs.map(e => e.quotedText)).toEqual(['9月10日前上传成绩单'])
    const rest = await confirm()
    expect(rest.tasks).toHaveLength(3)
    expect(rest.milestones).toEqual(first.milestones)
    expect(rest.workPackages).toEqual(first.workPackages)
    expect(rest.tasks.every(t => t.workPackageId === first.workPackages[0].id)).toBe(true)
    expect(rest.evidenceRefs.some(e => e.quotedText?.includes('调查表'))).toBe(false)
  })

  it('preserves independent custom objectives and their own evidence on partial confirmation', async () => {
    const { confirm } = await setup(shared, result => {
      withPackage(result)
      const stage = result.milestones[0]
      stage.objective = '跟进社会实践安排'
      stage.workPackages[0].objective = '归档纸质凭证'
      result.evidence.push({ ...result.evidence[0], id: 'heading', quote: '社会实践安排', quotedText: '社会实践安排' })
      stage.evidenceIds.push('heading')
    })
    const first = await confirm(0)
    expect(first.milestones[0].objective).toBe('跟进社会实践安排')
    expect(first.workPackages[0].objective).toBe('归档纸质凭证')
    expect(first.milestones[0].legacyData?.evidenceIds).toContain('heading')
    expect(first.evidenceRefs.some(e => e.quotedText === '社会实践安排')).toBe(true)
    const rest = await confirm()
    expect(rest.milestones).toEqual(first.milestones)
    expect(rest.workPackages).toEqual(first.workPackages)
  })

  it('saves package-specific evidence only with its selected package', async () => {
    const { confirm } = await setup(shared, result => {
      withPackage(result)
      const stage = result.milestones[0]
      const group = stage.workPackages[0]
      const remaining = group.tasks.splice(1)
      result.evidence.push(
        { ...result.evidence[0], id: 'group-one', quote: '调查表', quotedText: '调查表' },
        { ...result.evidence[1], id: 'group-two', quote: '成绩单', quotedText: '成绩单' },
      )
      group.objective = '整理纸质证明'
      group.evidenceIds = ['group-one']
      stage.workPackages.push({ ...group, tempId: 'other', title: '后续材料', order: 2, tasks: remaining, evidenceIds: ['group-two'] })
      stage.evidenceIds.push('group-two')
    })
    const first = await confirm(0)
    expect(first.workPackages).toHaveLength(1)
    expect(first.milestones[0].legacyData?.evidenceIds).not.toContain('group-two')
    expect(first.evidenceRefs.some(ref => ref.quotedText === '调查表')).toBe(true)
    expect(first.evidenceRefs.some(ref => ref.quotedText === '成绩单')).toBe(false)
    const all = await confirm()
    expect(all.workPackages).toHaveLength(2)
    expect(all.evidenceRefs.some(ref => ref.quotedText === '成绩单')).toBe(true)
    expect(all.milestones).toEqual(first.milestones)
  })

  it('keeps a shared heading and the selected date, excluding only evidence specific to a pending task', async () => {
    const { confirm } = await setup(shared, result => {
      withPackage(result)
      const stage = result.milestones[0]
      const group = stage.workPackages[0]
      const [first, pending] = group.tasks
      result.evidence.push(
        { ...result.evidence[0], id: 'heading', quote: '社会实践安排', quotedText: '社会实践安排' },
        { ...result.evidence[0], id: 'day', quote: '9月5日前', quotedText: '9月5日前' },
      )
      stage.title = '社会实践安排'
      group.title = '社会实践安排'
      pending.evidenceIds.push(...first.evidenceIds, 'heading', 'day')
      result.timePoints[0].evidenceIds = ['day']
      stage.evidenceIds.push('heading', 'day')
      group.evidenceIds.push('heading', 'day')
      result.projectSuggestion!.title = { ...result.projectSuggestion!.title, value: '社会实践安排', evidenceIds: ['heading'] }
    })
    const first = await confirm(0)
    for (const entity of [first.milestones[0], first.workPackages[0]]) {
      expect(entity.legacyData?.evidenceIds).toEqual(['evidence-1', 'heading', 'day'])
    }
    expect(first.projects.at(-1)?.legacyData?.evidenceIds).toEqual(['heading'])
    expect(first.evidenceRefs.map(ref => ref.legacyData?.recognitionEvidenceId).sort()).toEqual(['day', 'evidence-1', 'heading'])
    const later = await confirm(1)
    expect(later.evidenceRefs.filter(ref => ref.quotedText === '社会实践安排')).toHaveLength(1)
    expect(later.evidenceRefs).toEqual(expect.arrayContaining(first.evidenceRefs))
    expect(later.historyRecords).toEqual(expect.arrayContaining(first.historyRecords))
    expect(later.historyRecords.filter(ref => ref.entityType === 'milestone' || ref.entityType === 'work_package')).toHaveLength(2)
  })

  it('still refuses a child in a different project from its confirmed parent', async () => {
    const { choose, confirm, repo } = await setup(shared, result => {
      const [parent, child] = result.milestones[0].tasks
      child.parentTempId = parent.tempId
      child.hierarchyType = 'subtask'
    })
    await confirm(0)
    await choose('existing_project')
    const before = await repo.load()
    await expect(confirm(1)).rejects.toThrow('CROSS_PROJECT_REFERENCE')
    expect(await repo.load()).toEqual(before)
  })

  it('scopes a reused stage and package ID to the chosen project, including switches back', async () => {
    const { choose, confirm } = await setup(shared, withPackage)
    const first = await confirm(0)
    await choose('existing_project')
    const second = await confirm(1)
    await choose('new_project')
    const third = await confirm(2)
    await choose('existing_project')
    const fourth = await confirm(3)
    expect(fourth.projects).toHaveLength(2)
    expect(fourth.tasks).toHaveLength(4)
    expect(fourth.milestones).toHaveLength(2)
    expect(fourth.workPackages).toHaveLength(2)
    expect(fourth.tasks[0]).toEqual(first.tasks[0])
    expect(fourth.milestones).toEqual(second.milestones)
    expect(fourth.workPackages).toEqual(third.workPackages)
    for (const [index, task] of fourth.tasks.entries()) {
      const owner = index % 2 ? 'second' : first.tasks[0].projectId
      const stage = fourth.milestones.find(m => m.projectId === owner)!
      const group = fourth.workPackages.find(m => m.projectId === owner)!
      expect(task).toMatchObject({ projectId: owner, milestoneId: stage.id, workPackageId: group.id })
      expect(group.milestoneId).toBe(stage.id)
      expect(fourth.timePoints.find(t => t.taskId === task.id)?.milestoneId).toBe(stage.id)
    }
  })
})

it('retains the original round label for standalone tasks and events without creating projects', async () => {
  const { confirm, choose } = await setup('初赛：9月5日17点提交报名表。决赛：9月5日17点提交报名表。复赛：9月7日14点参加答辩。')
  await choose('standalone_task')
  const workspace = await confirm()
  expect(workspace.milestones).toEqual([])
  expect(workspace.tasks).toHaveLength(2)
  expect(workspace.events).toHaveLength(1)
  const before = structuredClone(workspace)
  const { stageLabels } = confirmedContext(workspace)
  expect(workspace.tasks.map(t => stageLabels.get(t.id))).toEqual(['初赛', '决赛'])
  expect(stageLabels.get(workspace.events[0].id)).toBe('复赛')
  expect(workspace).toEqual(before)
  const ref = workspace.evidenceRefs.find(ref => ref.quotedText === '初赛')!
  ref.sourceVersionId = 'different-version'
  expect(confirmedContext(workspace).stageLabels.has(workspace.tasks[0].id)).toBe(false)
  expect(confirmedContext(workspace).stageLabels.size).toBe(2)
})

it('reads back only the event-specific material quote from its own source version', async () => {
  const { confirm, choose } = await setup('9月5日14点参加安全培训，别忘了巡查记录。9月8日17点参加答辩，别忘了获奖证书。')
  await choose('standalone_task')
  const workspace = await confirm()
  expect(workspace.events).toHaveLength(2)
  const before = structuredClone(workspace)
  const { eventNotes } = confirmedContext(workspace)
  expect(workspace.events.map(e => eventNotes.get(e.id))).toEqual(['别忘了巡查记录', '别忘了获奖证书'])
  expect(workspace).toEqual(before)
  const ref = workspace.evidenceRefs.find(ref => ref.quotedText === '别忘了巡查记录')!
  ref.sourceVersionId = 'different-version'
  expect(confirmedContext(workspace).eventNotes.has(workspace.events[0].id)).toBe(false)
  expect(confirmedContext(workspace).eventNotes.size).toBe(1)
})

it('does not show an event note via a shared citation without its own matching event quote', async () => {
  const { confirm, choose } = await setup('9月5日14点参加安全培训，别忘了体检表。9月8日17点参加答辩，别忘了体检表。')
  await choose('standalone_task')
  const workspace = await confirm()
  expect(workspace.events).toHaveLength(2)
  expect(confirmedContext(workspace).eventNotes.size).toBe(2)
  const ref = workspace.evidenceRefs.find(ref => ref.quotedText?.includes('参加安全培训'))!
  ref.sourceVersionId = 'different-version'
  const { eventNotes } = confirmedContext(workspace)
  expect(eventNotes.has(workspace.events[0].id)).toBe(false)
  expect(eventNotes.get(workspace.events[1].id)).toBe('别忘了体检表')
})
