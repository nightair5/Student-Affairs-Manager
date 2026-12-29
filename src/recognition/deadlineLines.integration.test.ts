import { describe, expect, it } from 'vitest'
import { CapturePersistenceService } from '../domain/v2/capture'
import { commitDomainPlan } from '../domain/v2/domainCommit'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import { validateWorkspaceV8 } from '../domain/v2/validators/workspaceValidator'
import { buildCalendarAgenda } from '../lib/calendarEvents'
import { confirmedContext } from './confirmedContext'
import { buildLocalRecognition } from './pipeline'
import { validateRecognitionQuality } from './qualityValidator'
import { isDeadline, reviewTaskTimePoints, tasksOf } from './reviewSelection'
import { buildReviewPlan, reviewDraft, reviewPlanInput } from './reviewState'

const zone = 'Asia/Shanghai'
const now = '2026-03-08T00:00:00.000Z'
const days = ['2026-04-08', '2026-04-12']
const first = { title: '提交报名表', stage: '初赛', day: days[0], clock: '17:00', phrase: '4月8日17点' }
const next = { title: '提交报名表', stage: '复赛', day: days[1], clock: '18:00', phrase: '4月12日18点' }
const later = { ...next, day: '2026-04-15', phrase: '4月15日18点' }
const cases = [
  {
    label: '截止时间跟随阶段动作', title: '校园比赛',
    rawText: '初赛：\n提交报名表\n截止时间：4月8日17点\n复赛：\n提交报名表\n截止时间：4月12日18点',
    expected: [first, next],
  },
  {
    label: '清单后的交付声明分别成为两份材料的依据', title: '校园比赛',
    rawText: '第一阶段：\n1．提交报名表。\n2．上传授权书。\n以上材料均须在4月8日17点前提交，提交渠道：课程系统。',
    expected: [{ ...first, stage: '第一阶段' }, { ...first, stage: '第一阶段', title: '上传授权书' }],
  },
  {
    label: '阶段截止时间统领编号清单', title: '校园比赛',
    rawText: '初赛：\n截止时间：4月8日17点\n1.提交报名表\n2.上传介绍视频\n复赛：\n截止时间：4月12日18点\n1.提交报名表\n2.上传展示视频',
    expected: [first, { ...first, title: '上传介绍视频' }, next, { ...next, title: '上传展示视频' }],
  },
  {
    label: '普通分句各自跟随日期', title: '手动粘贴消息',
    rawText: '请提交报名表。\n截止日期为4月8日17点。\n请上传论文。\n截止日期为4月12日12点。',
    expected: [{ ...first, stage: '' }, { ...next, title: '上传论文', stage: '', clock: '12:00', phrase: '4月12日12点' }],
  },
  {
    label: '编号阶段标题括号内的截止只管本阶段', title: '校园比赛',
    rawText: '一、报名阶段（4月8日17点截止）\n提交报名表。\n二、作品提交阶段（4月15日18点截止）\n上传设计稿。',
    expected: [{ ...first, stage: '报名阶段' }, { ...later, stage: '作品提交阶段', title: '上传设计稿' }],
  },
  {
    label: '方括号阶段后的截止指向各自清单和同名任务', title: '校园比赛',
    rawText: '【初赛】（截止时间：4月8日17点）\n1. 提交报名表。\n2. 上传介绍视频。\n【复赛】（截止时间：4月15日18点）\n1. 提交报名表。\n2. 上传展示视频。',
    expected: [first, { ...first, title: '上传介绍视频' }, later, { ...later, title: '上传展示视频' }],
  },
]

async function replay(sample: typeof cases[number], reverse: boolean) {
  const { title, rawText, expected } = sample
  const deadlineLine = (phrase: string) => rawText.split('\n').find(line => line.includes(phrase))!.replace(/。$/u, '')
  const failures = new Set<string>()
  const check = (ok: boolean, problem: string) => { if (!ok) failures.add(problem) }
  const store = new MemoryWorkspaceRecordStore()
  const reopen = () => new CanonicalWorkspaceRepository(store)
  const repo = reopen()
  await repo.save({
    schemaVersion: 8, workspace: { id: 'local', title: '匿名回放', createdAt: now, updatedAt: now },
    settings: { defaultTimezone: zone, locale: 'zh-CN' },
    projects: [], sources: [], sourceVersions: [], recognitionRuns: [], extractionDrafts: [], milestones: [],
    workPackages: [], tasks: [], materials: [], timePoints: [], events: [], evidenceRefs: [], changeProposals: [],
    historyRecords: [], reminderRecords: [], preferences: { onboardingCompletedAt: null }, migrationMetadata: [], savedAt: now,
  })
  const capture = new CapturePersistenceService(repo)
  const handle = await capture.beginCapture({
    operationId: 'lines', sourceType: 'text', title, rawText, provider: 'local-rules',
    modelName: 'local-rules', promptVersion: null, pipelineVersion: 'test', now,
  })
  const start = (await reopen().load())!
  check(start.sourceVersions[0].rawText === rawText && start.sources[0].currentVersionId === handle.sourceVersionId
    && start.recognitionRuns[0].id === handle.recognitionRunId && start.extractionDrafts[0].id === handle.draftId
    && start.extractionDrafts[0].result === null && !start.tasks.length, '录入未在识别前落库')
  const result = await capture.recognize(handle, async () => buildLocalRecognition({
    sourceType: 'text', sourceTitle: title, content: rawText,
    projects: [], timezone: zone, referenceTime: new Date(now),
  }))
  const tasks = tasksOf(result)
  check(tasks.length === expected.length && !result.events.length, '任务数量或类型错误')
  check(new Set(tasks.map(t => t.tempId)).size === tasks.length, '任务标识重复')
  for (const issue of validateRecognitionQuality(result, rawText).issues) failures.add(issue.code + ' ' + (issue.evidence ?? ''))
  tasks.forEach((task, i) => {
    const target = expected[i]
    const due = reviewTaskTimePoints(result, task.tempId).filter(isDeadline)
    const evidence = result.evidence.filter(e => due.some(point => point.evidenceIds.includes(e.id)))
    const stage = result.milestones.find(m => m.tasks.some(t => t.tempId === task.tempId))?.title ?? ''
    if (target) {
      check(task.title === target.title && task.selected === true, task.tempId + ' 名称或勾选错误')
      check(target.stage ? target.stage === stage : !['初赛', '复赛'].includes(stage), task.tempId + ' 草稿阶段错误')
      check(due.length === 1 && task.timePointTempIds.includes(due[0].tempId)
        && evidence.some(e => e.quote.includes(deadlineLine(target.phrase)) && rawText.includes(e.quote)), task.tempId + ' 截止依据缺失或错配')
    }
  })
  const order = tasks.map(t => t.tempId)
  if (reverse) order.reverse()
  const accepted = new Set<string>()
  for (const tempId of order) {
    const before = (await reopen().load())!
    const view = workspaceV8ToLegacyView(before)
    const draft = reviewDraft(view.drafts[0], before.extractionDrafts[0], [], view.events)
    const item = draft.items.find(d => d.suggestion.id === tempId)
    if (!item || item.status !== '待确认') { failures.add(tempId + ' 不是待确认项'); continue }
    const wanted = expected[tasks.findIndex(t => t.tempId === tempId)]
    check(!!wanted && item.suggestion.deadline === wanted.day + 'T' + wanted.clock + ':00+08:00', tempId + ' 核对页截止错误')
    const input = reviewPlanInput(draft, view.events, item.id)
    if (input.error || !input.selection) { failures.add(tempId + ' ' + input.error); continue }
    check(!input.selection.taskOverrides?.[tempId]?.deadline, '识别时间被当作手动改期')
    const plan = buildReviewPlan(before, handle.draftId, input.selection)
    const saved = await commitDomainPlan(reopen(), plan, now)
    await commitDomainPlan(reopen(), plan, now)
    const back = (await reopen().load())!
    check(JSON.stringify(back) === JSON.stringify(saved), '读回或同计划重放改变结果')
    check(validateWorkspaceV8(back).issues.length === 0, '工作区校验失败')
    check(back.sourceVersions[0].rawText === rawText && JSON.stringify(back.extractionDrafts[0].result) === JSON.stringify(result),
      '原文或草稿被改写')
    accepted.add(tempId)
    check(back.tasks.length === accepted.size && back.extractionDrafts[0].commitOperationIds.length === accepted.size, '提前建任务或重复确认')
    check(back.milestones.every(m => back.tasks.some(t => t.milestoneId === m.id)), '提前创建空阶段')
    check(back.timePoints.every(p => p.relatedTaskIds.length > 0 && p.relatedTaskIds.every(id => back.tasks.some(t => t.id === id))), '孤立截止时间')
    const restored = workspaceV8ToLegacyView(back)
    const { stageLabels } = confirmedContext(back)
    const visible = [...new Set(expected.map(target => target.day))]
    const agenda = buildCalendarAgenda(restored.tasks, restored.events, visible, zone)
    check(agenda.entries.length === accepted.size, '日历事项数量错误')
    const quotes = (ids: unknown) => back.evidenceRefs.filter(e => Array.isArray(ids)
      && ids.includes(e.legacyData?.recognitionEvidenceId) && e.sourceVersionId === handle.sourceVersionId
      && e.quotedText && rawText.includes(e.quotedText)).map(e => e.quotedText!)
    for (const id of accepted) {
      const expectedTask = expected[tasks.findIndex(t => t.tempId === id)]
      const task = back.tasks.find(t => t.legacyData?.recognitionTempId === id)
      if (!task || !expectedTask) { failures.add(id + ' 读回任务不匹配'); continue }
      const { stage, title: action, day, clock, phrase } = expectedTask
      const label = stageLabels.get(task.id)
      check(task.title === action && (stage ? stage === label : label !== '初赛' && label !== '复赛'), id + ' 名称或阶段错配')
      const texts = quotes(task.legacyData?.evidenceIds)
      check(texts.some(text => text.includes(action)) && (!stage || texts.includes(stage)), id + ' 任务原句或阶段依据缺失')
      const points = back.timePoints.filter(p => p.relatedTaskIds.includes(task.id))
      const [point] = points
      check(points.length === 1 && point.precision === 'exact' && !point.needsConfirmation
        && point.milestoneId === task.milestoneId && point.timezone === zone
        && point.normalizedValue === day + 'T' + clock + ':00+08:00'
        && quotes(point.legacyData?.evidenceIds).some(text => text.includes(deadlineLine(phrase))), id + ' 正式截止或依据错误')
      const shown = agenda.byDate.get(day)?.filter(entry => entry.kind === 'task' && entry.task.id === task.id)
      check(shown?.length === 1 && shown[0].start.time === clock, id + ' 日历时间错配')
    }
  }
  check(accepted.size === expected.length, '未全部确认')
  return [...failures]
}

describe.each(cases)('跨行日期 · $label', sample => {
  it.each([false, true])('逐项提交后刷新，阶段、依据和日历保持一致，逆序提交 %s', async reverse => {
    expect(await replay(sample, reverse)).toEqual([])
  })
})
