import { describe, expect, it } from 'vitest'
import { CapturePersistenceService } from '../domain/v2/capture'
import { commitDomainPlan } from '../domain/v2/domainCommit'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { getFocusTasks } from '../lib/taskLogic'
import { createReviewPersistence } from '../lib/reviewPersistence'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import { archivedReviews, changeReviewArchive } from './reviewArchive'
import { applyDaySchedule, daySchedule, previewDaySchedule } from './daySchedule'
import { buildLocalRecognition } from './pipeline'
import { buildReviewPlan, reviewDraft, reviewPlanInput, setTaskSelection } from './reviewState'

const now = '2026-08-08T09:00:00.000Z'

async function capture(rawText: string) {
  const store = new MemoryWorkspaceRecordStore()
  const repo = new CanonicalWorkspaceRepository(store)
  const before = createGoldenWorkspaceV8()
  await repo.save(before)
  const service = new CapturePersistenceService(repo)
  const handle = await service.beginCapture({
    operationId: 'notice-replay', sourceType: 'text', title: '匿名补充通知', rawText,
    provider: 'local-rules', modelName: null, promptVersion: null, pipelineVersion: 'local-test', now,
  })
  await service.recognize(handle, async () => buildLocalRecognition({
    content: rawText, sourceType: 'text', sourceTitle: '匿名补充通知', projects: [],
    referenceTime: new Date(now), timezone: 'Asia/Shanghai',
  }))
  async function reopen() {
    const data = (await new CanonicalWorkspaceRepository(store).load())!
    const view = workspaceV8ToLegacyView(data)
    const canonical = data.extractionDrafts.find(d => d.id === handle.draftId)!
    const draft = reviewDraft(view.drafts.find(d => d.id === handle.draftId)!, canonical, view.recognitionFeedback, view.events)
    return { data, view: { ...view, drafts: view.drafts.map(d => d.id === draft.id ? draft : d) }, draft }
  }
  async function confirm(itemId?: string) {
    const { data, view, draft } = await reopen()
    const { selection, error } = reviewPlanInput(draft, view.events, itemId)
    expect(error).toBe('')
    const plan = buildReviewPlan(data, draft.id, selection!)
    await commitDomainPlan(repo, plan, now)
    const saved = await repo.load()
    await commitDomainPlan(repo, plan, now)
    const final = (await new CanonicalWorkspaceRepository(store).load())!
    expect(final).toEqual(saved)
    for (const key of ['tasks', 'events', 'timePoints', 'materials', 'reminderRecords', 'sourceVersions', 'historyRecords'] as const) {
      for (const previous of before[key]) expect(final[key].find(entity => entity.id === previous.id)).toEqual(previous)
    }
    const tasks = final.tasks.filter(t => !before.tasks.some(old => old.id === t.id))
    const times = final.timePoints.filter(t => !before.timePoints.some(old => old.id === t.id))
    const materials = final.materials.filter(m => !before.materials.some(old => old.id === m.id))
    expect(final.events).toEqual(before.events)
    expect(final.sourceVersions.some(v => v.rawText === rawText)).toBe(true)
    const evidence = final.evidenceRefs.filter(ref => ref.sourceVersionId === handle.sourceVersionId)
    function materialQuotes(material: typeof materials[number]) {
      const ids = material.legacyData?.evidenceIds
      if (!Array.isArray(ids) || !ids.length) throw new Error('Missing material evidence')
      return ids.map(id => {
        const quote = evidence.find(ref => ref.legacyData?.recognitionEvidenceId === id)?.quotedText
        expect(quote).toBeTruthy()
        expect(rawText).toContain(quote)
        return quote
      })
    }
    return { tasks, times, materials, final, evidence, materialQuotes }
  }
  return { before, repo, reopen, confirm }
}

describe('shared date editing through the stored workspace', () => {
  const text = '31号一天三步：8:40拿审批单，11:30前找导师签字，17:20前传扫描版。'
  it.each([false, true])('preserves clocks, feedback and sources on reload and commit (partial %s)', async partial => {
    const { repo, reopen, confirm } = await capture(text)
    const { data, view, draft } = await reopen()
    const original = view.sources.find(s => s.id === draft.sourceId)?.rawText
    expect(original).toBe(text)
    expect(reviewPlanInput(draft, view.events).error).toBeTruthy()
    expect(daySchedule(draft, text)?.items).toHaveLength(3)
    expect(applyDaySchedule(draft, text, '2026-09').draft).toBe(draft)
    const planned = previewDaySchedule(draft, text, '2026-10')
    expect(planned.error).toEqual('')
    const change = applyDaySchedule(draft, text, '2026-10', now)
    expect(change.error).toEqual('')
    expect(change.feedback).toBeDefined()
    const savedView = { ...view, drafts: view.drafts.map(d => d.id === draft.id ? change.draft : d),
      recognitionFeedback: [...view.recognitionFeedback, change.feedback!] }
    const persistence = createReviewPersistence(repo, () => { throw new Error('Already initialized') })
    persistence.loaded(view)
    await persistence.save(savedView, savedView)
    const reloaded = await reopen()
    expect(reloaded.view.recognitionFeedback).toContainEqual(change.feedback)
    expect(reloaded.draft.items.map(item => item.suggestion.deadline)).toEqual(planned.items.map(item => item.deadline))
    expect(reloaded.draft.items.every(item => item.history?.length)).toBe(true)
    expect(daySchedule(reloaded.draft, text)).toBeUndefined()
    for (const key of ['tasks', 'timePoints', 'materials', 'events', 'sourceVersions'] as const) {
      expect(reloaded.data[key]).toEqual(data[key])
    }
    if (partial) {
      const first = await confirm(reloaded.draft.items[1].id)
      expect(first.tasks.map(t => t.title)).toEqual(['找导师签字'])
      expect(first.times.map(t => t.rawText)).toEqual(['11:30前'])
    }
    const { tasks, times, evidence } = await confirm()
    expect(tasks).toHaveLength(3)
    expect(times).toHaveLength(3)
    for (const entry of planned.items) {
      const task = tasks.find(t => t.title === entry.title)
      expect(task).toBeDefined()
      expect(times.find(p => p.taskId === task!.id)).toMatchObject({ rawText: entry.rawText, normalizedValue: entry.deadline })
    }
    expect(evidence.some(ref => ref.quotedText === '31号一天三步：')).toBe(true)
    expect((await reopen()).draft.items.map(item => item.status)).toEqual(['已确认', '已确认', '已确认'])
  })
})

it('saves one stated delivery with the time from the heading and both concrete materials', async () => {
  const raw = '实验作业的受理截止时刻为9月11日18点，请通过教学平台上传源代码和说明文档。'
  const { confirm, reopen } = await capture(raw)
  const { draft } = await reopen()
  expect(draft.items).toHaveLength(1)
  const { tasks, times, materials, evidence } = await confirm()
  expect(tasks).toMatchObject([{ title: '上传源代码和说明文档' }])
  expect(times).toMatchObject([{ normalizedValue: '2026-09-11T18:00:00+08:00', taskId: tasks[0].id }])
  expect(materials).toMatchObject(['源代码', '说明文档'].map(name => ({
    name, submissionChannel: '教学平台', relatedTaskIds: [tasks[0].id],
  })))
  expect(evidence.some(ref => ref.quotedText === raw.slice(0, -1))).toBe(true)
})

describe('material delivery channels after confirming and reopening a notice', () => {
  it.each([0, 1])('keeps same-name submissions separate when confirming item %i first', async index => {
    const routes = [
      { title: '上传报名表', channel: '学院网站', quote: '请在学院网站上传报名表' },
      { title: '提交报名表', channel: '学院办公室', quote: '请将报名表交到学院办公室' },
    ]
    const { reopen, confirm } = await capture('请在学院网站上传报名表，请将报名表交到学院办公室。')
    const { draft } = await reopen()
    expect(draft.items.map(item => item.suggestion.title)).toEqual(routes.map(route => route.title))
    const first = await confirm(draft.items[index].id)
    expect(first.tasks).toMatchObject([{ title: routes[index].title }])
    expect(first.materials).toMatchObject([{
      name: '报名表', submissionChannel: routes[index].channel, relatedTaskIds: [first.tasks[0].id],
    }])
    expect(first.materialQuotes(first.materials[0])).toEqual([routes[index].quote])
    const pending = (await reopen()).draft
    expect(pending.status).toBe('部分确认')
    expect(pending.items[1 - index].status).toBe('待确认')
    const both = await confirm()
    expect(both.tasks).toHaveLength(2)
    expect(both.materials).toHaveLength(2)
    expect(both.materials).toContainEqual(first.materials[0])
    for (const route of routes) {
      const task = both.tasks.find(item => item.title === route.title)!
      const material = both.materials.find(item => item.relatedTaskIds.includes(task.id))!
      expect(material).toMatchObject({ name: '报名表', submissionChannel: route.channel, relatedTaskIds: [task.id] })
      expect(both.materialQuotes(material)).toEqual([route.quote])
    }
    expect((await reopen()).draft.status).toBe('已确认')
  })

  it('keeps the channel and its evidence on an attachment but not the next submission', async () => {
    const { confirm } = await capture('请在教务系统中提交申请表并附上成绩单。另将授权书交至学院办公室。')
    const { tasks, materials, materialQuotes } = await confirm()
    const application = tasks.find(item => item.title === '提交申请表')!
    const letter = tasks.find(item => item.title === '提交授权书')!
    expect(tasks).toHaveLength(2)
    expect(materials).toHaveLength(3)
    for (const name of ['申请表', '成绩单']) {
      const material = materials.find(item => item.name === name)!
      expect(material).toMatchObject({ submissionChannel: '教务系统', relatedTaskIds: [application.id] })
      expect(materialQuotes(material)).toContain('请在教务系统中提交申请表')
      if (name === '成绩单') expect(materialQuotes(material)).toContain('附上成绩单')
    }
    const authorization = materials.find(item => item.name === '授权书')!
    expect(authorization).toMatchObject({ submissionChannel: '学院办公室', relatedTaskIds: [letter.id] })
    expect(materialQuotes(authorization)).toEqual(['另将授权书交至学院办公室'])
  })

  it('uses the corrected destination and retains both quotes without moving the deadline', async () => {
    const { confirm } = await capture('请于9月8日17点前将报名表提交至学院邮箱，现改为教务系统。')
    const { tasks, materials, times, materialQuotes } = await confirm()
    expect(tasks).toMatchObject([{ title: '提交报名表' }])
    expect(materials).toMatchObject([{ name: '报名表', submissionChannel: '教务系统', relatedTaskIds: [tasks[0].id] }])
    expect(times).toMatchObject([{ normalizedValue: '2026-09-08T17:00:00+08:00', taskId: tasks[0].id }])
    expect(materialQuotes(materials[0])).toEqual(expect.arrayContaining(['请于9月8日17点前将报名表提交至学院邮箱', '现改为教务系统']))
  })

  it.each([
    ['请于9月8日17点前提交报名表。', '报名表', '请于9月8日17点前提交报名表'],
    ['请通过教务系统或学院网站提交申请表。', '申请表', '教务系统或学院网站'],
    ['请在教务系统提交报名表，提交渠道另行通知。', '报名表', '提交渠道另行通知'],
  ])('does not fill an absent, ambiguous or deferred route in %s', async (content, name, wording) => {
    const { reopen, confirm } = await capture(content)
    const { draft } = await reopen()
    expect(draft.recognitionResult?.materials).toMatchObject([{ name, submissionChannel: null }])
    const { materials, evidence, tasks } = await confirm()
    expect(tasks).toHaveLength(1)
    expect(materials).toMatchObject([{ name, submissionChannel: null, relatedTaskIds: [tasks[0].id] }])
    expect(evidence.some(ref => ref.quotedText?.includes(wording) && content.includes(ref.quotedText))).toBe(true)
  })
})

describe('reviewing repeated and withdrawn clauses inside an existing workspace', () => {
  it('creates one graph on retry without reviving a withdrawn interval', async () => {
    const { confirm } = await capture('9月1日14:00至16:00参加交流会，现已取消。' + '请于9月3日17点提交报告。'.repeat(22))
    const { tasks, times, materials } = await confirm()
    expect(tasks.map(t => t.title)).toEqual(['提交报告'])
    expect(times).toMatchObject([{ taskId: tasks[0].id, rawText: '9月3日17点' }])
    expect(materials).toMatchObject([{ name: '报告', relatedTaskIds: [tasks[0].id] }])
  })
  it('remembers a switch to an alternative with an extra attachment after reopening', async () => {
    const { repo, reopen, confirm } = await capture('请于9月3日17点提交申请表。已获奖的同学，请于9月3日17点提交申请表并附上证书。')
    const { data, view, draft } = await reopen()
    expect(draft.items.map(item => item.selected)).toEqual([true, false])
    const cleared = setTaskSelection(draft, draft.items[0].id, false, now)
    const selected = setTaskSelection(cleared, draft.items[1].id, true, now)
    const persistence = createReviewPersistence(repo, () => { throw new Error('Already initialized') })
    persistence.loaded(view)
    const edited = { ...view, drafts: view.drafts.map(d => d.id === draft.id ? selected : d) }
    await persistence.save(edited, edited)
    const updated = (await reopen()).data
    for (const key of ['tasks', 'events', 'timePoints', 'materials', 'reminderRecords', 'historyRecords', 'sourceVersions', 'evidenceRefs'] as const) {
      expect(updated[key]).toEqual(data[key])
    }
    expect((await reopen()).draft.items.map(item => item.selected)).toEqual([false, true])
    const { tasks, times, materials, final } = await confirm()
    expect(tasks.map(t => t.title)).toEqual(['提交申请表'])
    expect(times).toMatchObject([{ taskId: tasks[0].id }])
    expect(materials.map(m => m.name).sort()).toEqual(['申请表', '证书'].sort())
    expect(materials.every(m => m.relatedTaskIds.join() === tasks[0].id)).toBe(true)
    expect(final.evidenceRefs.some(ref => ref.quotedText?.includes('已获奖'))).toBe(true)
  })
  it('recovers the unchecked alternative after archiving a partially confirmed review and reloading', async () => {
    const { repo, reopen, confirm } = await capture('请于9月3日17点提交申请表。已获奖的同学，请于9月3日17点提交申请表并附上证书。')
    const { final } = await confirm()
    for (const archive of [true, false]) {
      const { view, draft } = await reopen()
      const persistence = createReviewPersistence(repo, () => { throw new Error('Already initialized') })
      persistence.loaded(view)
      const change = changeReviewArchive(view.drafts, view.sources, view.events, [draft.id], archive, now)
      expect(change.changed).toEqual([draft.id])
      const next = { ...view, ...change }
      await persistence.save(next, next)
      const after = await reopen()
      expect(archivedReviews(after.view.drafts)).toHaveLength(archive ? 1 : 0)
      expect(after.draft.workflowStatus).toBe(archive ? 'archived' : 'partially_confirmed')
      expect(after.draft.items[0].status).toBe('已确认')
      expect(after.draft.items[1]).toMatchObject({ status: '待确认', selected: false })
      expect(after.data.sourceVersions).toEqual(final.sourceVersions)
      expect(after.data.tasks).toEqual(final.tasks)
      expect(after.data.materials).toEqual(final.materials)
      expect(after.data.timePoints).toEqual(final.timePoints)
    }
  })
  it('leaves the source in review if another run still needs a decision', async () => {
    const { reopen } = await capture('请于9月3日17点提交申请表。')
    const { view, draft } = await reopen()
    const another = { ...draft, id: 'later-run' }
    const change = changeReviewArchive([draft, another], view.sources, view.events, [draft.id], true, now)
    expect(change.drafts[1]).toBe(another)
    expect(change.sources.find(s => s.id === draft.sourceId)?.status).toBe('needs_review')
  })
  it('preserves the evidence for an informational checklist without committing any records', async () => {
    const content = '校园卡、设备借用单是办理所需；《设备目录》在附件里仅供查询。'
    const { before, reopen } = await capture(content)
    const { draft, data } = await reopen()
    expect(draft.items).toHaveLength(0)
    expect(draft.recognitionResult?.ambiguities).toMatchObject([{ field: '办理材料' }])
    expect(draft.recognitionResult?.evidence.map(e => e.quote)).toEqual(['校园卡、设备借用单是办理所需'])
    expect(data.tasks).toEqual(before.tasks)
    expect(data.materials).toEqual(before.materials)
    expect(data.timePoints).toEqual(before.timePoints)
    expect(data.projects).toEqual(before.projects)
  })
  it('requires positive selection for a joint delivery and then commits both materials and one time', async () => {
    const { repo, reopen, confirm } = await capture('交互图表加数据来源说明，备注里的时间别漏：9月15日20:00前。')
    const { draft, view } = await reopen()
    expect(draft.items.map(item => item.selected)).toEqual([false])
    expect(reviewPlanInput(draft, view.events).selection?.taskTempIds ?? []).toEqual([])
    const persistence = createReviewPersistence(repo, () => { throw new Error('Already initialized') })
    persistence.loaded(view)
    const selected = setTaskSelection(draft, draft.items[0].id, true, now)
    const next = { ...view, drafts: view.drafts.map(d => d.id === draft.id ? selected : d) }
    await persistence.save(next, next)
    const { tasks, times, materials } = await confirm()
    expect(tasks.map(t => t.title)).toEqual(['交付交互图表、数据来源说明'])
    expect(times).toMatchObject([{ taskId: tasks[0].id, rawText: '9月15日20:00前' }])
    expect(materials.map(m => m.name)).toEqual(['交互图表', '数据来源说明'])
    expect(materials.every(m => m.relatedTaskIds.join() === tasks[0].id)).toBe(true)
  })
  it('links prerequisite IDs to the right dates when both steps are accepted', async () => {
    const { confirm } = await capture('请于9月15日提交申请表后于9月20日领取证书。')
    const { tasks, times, materials, final } = await confirm()
    const first = tasks.find(t => t.title === '提交申请表')!
    const second = tasks.find(t => t.title === '领取证书')!
    expect(tasks).toHaveLength(2)
    expect(first.dependencyIds).toEqual([])
    expect(second.dependencyIds).toEqual([first.id])
    const focus = workspaceV8ToLegacyView(final).tasks.filter(t => t.id === first.id || t.id === second.id)
    expect(getFocusTasks(focus, new Date(now)).map(t => t.id)).toEqual([first.id])
    expect(getFocusTasks(focus.map(t => t.id === first.id ? { ...t, status: '已完成' } : t), new Date(now))
      .map(t => t.id)).toEqual([second.id])
    expect(times.find(p => p.taskId === first.id)?.normalizedValue).toBe('2026-09-15')
    expect(times.find(p => p.taskId === second.id)?.normalizedValue).toBe('2026-09-20')
    expect(materials.find(m => m.name === '申请表')?.relatedTaskIds).toEqual([first.id])
    expect(materials.find(m => m.name === '证书')?.relatedTaskIds).toEqual([second.id])
  })
  it('blocks confirming step two alone until the first is confirmed, then keeps the original dependency', async () => {
    const { repo, reopen, confirm } = await capture('请先于9月15日填写报名表，然后于9月20日上传成绩单。')
    const { data, view, draft } = await reopen()
    const [first, later] = draft.items
    const blocked = reviewPlanInput(draft, view.events, later.id)
    expect(blocked.error).toContain('前置任务')
    expect(await repo.load()).toEqual(data)
    const input = reviewPlanInput(draft, view.events, first.id)
    expect(input.error).toBe('')
    const saved = await commitDomainPlan(repo, buildReviewPlan(data, draft.id, input.selection!), now)
    const added = saved.tasks.filter(t => !data.tasks.some(prior => prior.id === t.id))
    expect(added).toHaveLength(1)
    const accepted = added[0]
    expect(accepted.title).toBe('填写报名表')
    expect(data.tasks.some(t => t.title === accepted.title)).toBe(true)
    expect(accepted).toBeDefined()
    const { tasks, final } = await confirm()
    expect(tasks).toHaveLength(2)
    expect(tasks.find(t => t.title === '上传成绩单')?.dependencyIds).toEqual([accepted.id])
    expect(final.tasks.find(t => t.id === accepted.id)).toEqual(accepted)
  })
  it('has nothing to commit when all requests are withdrawn', async () => {
    const { before, reopen } = await capture('请提交报告，现已取消。9月1日参加说明会，现已取消。')
    const { draft, data, view } = await reopen()
    expect(draft.items).toEqual([])
    expect(reviewPlanInput(draft, view.events).selection?.taskTempIds ?? []).toEqual([])
    expect(data.tasks).toEqual(before.tasks)
    expect(data.projects).toEqual(before.projects)
    expect(data.events).toEqual(before.events)
    expect(draft.recognitionResult?.ambiguities.filter(a => a.field === '取消说明')).toHaveLength(2)
  })
})
