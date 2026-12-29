import { assert, describe, it } from 'vitest'
import { CapturePersistenceService } from '../domain/v2/capture'
import { commitDomainPlan } from '../domain/v2/domainCommit'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { CanonicalWorkspaceRepository, MemoryWorkspaceRecordStore } from '../domain/v2/repository'
import { validateWorkspaceV8 } from '../domain/v2/validators/workspaceValidator'
import { buildLocalRecognition } from './pipeline'
import { validateRecognitionQuality } from './qualityValidator'
import { tasksOf } from './reviewSelection'
import { buildReviewPlan, reviewDraft, reviewPlanInput } from './reviewState'

const zone = 'Asia/Shanghai'
const now = '2026-03-08T00:00:00.000Z'

interface Expected {
  title: string
  materials: string[]
  channel: string | null
  lines: string[]
  exclude: string[]
}

const report: Expected = {
  title: '上传实习报告', materials: ['实习报告'], channel: null, lines: [],
  exclude: ['海报', '竞赛系统', '竞赛平台', 'A1', '学号姓名'],
}
const poster = (title: string, label: string, channel: string): Expected => ({
  title, materials: ['海报'], channel,
  lines: ['海报格式：A1竖版PDF', '海报命名格式：学号姓名', label + '：' + channel],
  exclude: ['实习报告'],
})

const cases = [
  {
    label: '跨段另附材料只属于具名表格',
    rawText: '请提交课程论文，提交渠道：课程系统。\n\n社团报名表须附学生证复印件。\n请提交社团报名表，提交渠道：社团平台。',
    expected: [
      { title: '提交课程论文', materials: ['课程论文'], channel: '课程系统', lines: ['提交渠道：课程系统'],
        exclude: ['社团报名表', '学生证复印件', '社团平台'] },
      { title: '提交社团报名表', materials: ['社团报名表', '学生证复印件'], channel: '社团平台', lines: ['提交渠道：社团平台'],
        exclude: ['课程论文', '课程系统'] },
    ],
  },
  {
    label: '独立字段行先于海报动作',
    rawText: '请上传实习报告。\n海报格式：A1竖版PDF。\n海报命名格式：学号姓名。\n海报上传平台：竞赛系统。\n请上传海报。',
    expected: [report, poster('上传海报', '海报上传平台', '竞赛系统')],
  },
  {
    label: '独立字段行越过无关报告指回海报',
    rawText: '请提交海报。\n请上传实习报告。\n海报命名格式：学号姓名。\n海报格式：A1竖版PDF。\n海报提交渠道：竞赛平台。',
    expected: [poster('提交海报', '海报提交渠道', '竞赛平台'), report],
  },
]

type Fields = {
  name: string
  required: boolean
  formatRequirements: string[]
  namingRequirements: string[]
  submissionChannel: string | null
}

async function replay(sample: typeof cases[number], reverse: boolean) {
  const { rawText, expected } = sample
  const failures = new Set<string>()
  const check = (ok: boolean, problem: string) => { if (!ok) failures.add(problem) }
  const exact = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
  const store = new MemoryWorkspaceRecordStore()
  const reopen = () => new CanonicalWorkspaceRepository(store)
  const repo = reopen()
  await repo.save({
    schemaVersion: 8, workspace: { id: 'memory', title: '匿名回放', createdAt: now, updatedAt: now },
    settings: { defaultTimezone: zone, locale: 'zh-CN' },
    projects: [], sources: [], sourceVersions: [], recognitionRuns: [], extractionDrafts: [], milestones: [],
    workPackages: [], tasks: [], materials: [], timePoints: [], events: [], evidenceRefs: [], changeProposals: [],
    historyRecords: [], reminderRecords: [], preferences: { onboardingCompletedAt: null }, migrationMetadata: [], savedAt: now,
  })
  const title = '匿名材料通知'
  const capture = new CapturePersistenceService(repo)
  const handle = await capture.beginCapture({
    operationId: 'materials', sourceType: 'text', title, rawText, provider: 'local-rules',
    modelName: 'local-rules', promptVersion: null, pipelineVersion: 'test', now,
  })
  const start = (await reopen().load())!
  check(!start.tasks.length && !start.materials.length && start.sourceVersions[0].rawText === rawText
    && start.extractionDrafts[0].result === null, '录入时意外建立任务或材料')
  const result = await capture.recognize(handle, async () => buildLocalRecognition({
    content: rawText, sourceType: 'text', sourceTitle: title, referenceTime: new Date(now), projects: [], timezone: zone,
  }))
  const tasks = tasksOf(result)
  check(exact(tasks.map(t => t.title), expected.map(t => t.title)) && !result.events.length, '任务遗漏或将字段误建为事项')
  for (const issue of validateRecognitionQuality(result, rawText).issues) failures.add('质量检查 ' + issue.code)
  const accepted: Expected[] = []
  const priorMaterials = new Map<string, string>()
  const draftQuotes = (ids: string[]) => ids.map(id => result.evidence.find(e => e.id === id)?.quote ?? '')
  function checkQuotes(target: Expected, stage: string, quotes: string[], required: string[]) {
    check(quotes.length > 0 && quotes.every(q => q.length > 0 && rawText.includes(q)), stage + '缺少逐字原文依据')
    check(required.every(line => quotes.some(q => q.includes(line))), stage + '缺少对应字段依据')
    check(!quotes.some(q => target.exclude.some(word => q.includes(word))), stage + '引用了另一项的原文')
  }
  function checkMaterial(target: Expected, material: Fields, references: string[], phase: string) {
    const stage = phase + target.title + '/' + material.name
    const required = [material.name, ...target.lines]
    if (material.name === '学生证复印件') required.push('社团报名表须附学生证复印件')
    checkQuotes(target, stage, references, required)
    check(material.required && material.submissionChannel === target.channel, stage + '渠道或必需状态错误')
    if (material.name === '海报') {
      check(['A1', '竖版', 'PDF'].every(value => material.formatRequirements.some(x => x.includes(value))), stage + '格式错误')
      check(material.namingRequirements.some(x => x.includes('学号姓名')), stage + '命名错误')
      check(!material.namingRequirements.some(x => /A1|竖版|PDF/u.test(x))
        && !material.formatRequirements.some(x => x.includes('学号姓名')), stage + '格式和命名串用')
    } else {
      check(!material.formatRequirements.length && !material.namingRequirements.length, stage + '误挂格式或命名')
    }
  }
  const allNames = expected.flatMap(t => t.materials)
  check(exact(result.materials.map(m => m.name), allNames), '识别材料遗漏或重复')
  for (const target of expected) {
    const task = tasks.find(t => t.title === target.title)
    if (!task) { failures.add(target.title + '未识别'); continue }
    check(task.selected === true, target.title + '明示任务未勾选')
    checkQuotes(target, '识别 ' + target.title, draftQuotes(task.evidenceIds), [target.title])
    const links = result.materials.filter(m => m.relatedTaskTempIds.includes(task.tempId))
    check(exact(links.map(m => m.name), target.materials) && exact(links.map(m => m.tempId), task.materialTempIds),
      target.title + '材料归属或双向关系错误')
    for (const m of links) {
      check(m.selected === true && exact(m.relatedTaskTempIds, [task.tempId]), m.name + '未勾选或关联多项')
      checkMaterial(target, m, draftQuotes(m.evidenceIds), '识别 ')
    }
  }
  for (const target of reverse ? [...expected].reverse() : expected) {
    const before = (await reopen().load())!
    const view = workspaceV8ToLegacyView(before)
    const draft = reviewDraft(view.drafts[0], before.extractionDrafts[0], [], view.events)
    const task = tasks.find(t => t.title === target.title)
    const item = draft.items.find(d => d.suggestion.id === task?.tempId)
    if (!task || !item || item.status !== '待确认') { failures.add(target.title + '不是待确认项'); continue }
    const input = reviewPlanInput(draft, view.events, item.id)
    if (input.error || !input.selection) { failures.add(target.title + '无法确认 ' + input.error); continue }
    const wanted = result.materials.filter(m => target.materials.includes(m.name)).map(m => m.tempId)
    check(exact(input.selection.taskTempIds, [task.tempId]) && exact(input.selection.materialTempIds, wanted),
      target.title + '单项确认选择错误')
    const plan = buildReviewPlan(before, handle.draftId, input.selection)
    const saved = await commitDomainPlan(reopen(), plan, now)
    await commitDomainPlan(reopen(), plan, now)
    const back = (await reopen().load())!
    accepted.push(target)
    check(JSON.stringify(saved) === JSON.stringify(back), '重放同一计划或读回改变结果')
    check(!validateWorkspaceV8(back).issues.length, '正式图校验失败')
    check(back.sourceVersions[0].rawText === rawText && JSON.stringify(back.extractionDrafts[0].result) === JSON.stringify(result),
      '原文或草稿被改写')
    check(exact(back.tasks.map(t => t.title), accepted.map(t => t.title))
      && back.extractionDrafts[0].commitOperationIds.length === accepted.length, '未确认任务提前创建或重复入库')
    check(exact(back.materials.map(m => m.name), accepted.flatMap(t => t.materials)), '已确认材料遗漏、重复或提前入库')
    for (const [id, snapshot] of priorMaterials) {
      check(JSON.stringify(back.materials.find(m => m.id === id)) === snapshot, '后一次确认改写已确认材料')
    }
    for (const m of back.materials) priorMaterials.set(m.id, JSON.stringify(m))
    const restored = workspaceV8ToLegacyView(back)
    const quotes = (ids: unknown): string[] => Array.isArray(ids) ? ids.map(id =>
      back.evidenceRefs.find(e => e.id === 'evidence:' + handle.draftId + ':' + id
        && e.legacyData?.recognitionEvidenceId === id && e.sourceVersionId === handle.sourceVersionId)?.quotedText ?? '') : []
    for (const wantedTask of accepted) {
      const row = back.tasks.find(t => t.title === wantedTask.title)
      if (!row) { failures.add(wantedTask.title + '未读回'); continue }
      const loaded = restored.tasks.find(t => t.id === row.id)
      check(!!loaded && exact(loaded.materials.map(m => m.name), wantedTask.materials), wantedTask.title + '详情材料错配')
      checkQuotes(wantedTask, '读回 ' + row.title, quotes(row.legacyData?.evidenceIds), [row.title])
      const linked = back.materials.filter(m => m.relatedTaskIds.includes(row.id))
      check(exact(linked.map(m => m.name), wantedTask.materials), row.title + '正式材料错配')
      for (const m of linked) {
        check(exact(m.relatedTaskIds, [row.id]), m.name + '被重复关联')
        const original = result.materials.find(ref => ref.tempId === m.legacyData?.recognitionTempId)
        check(original?.name === m.name && original.relatedTaskTempIds.includes(String(row.legacyData?.recognitionTempId)),
          m.name + '正式材料未指回同一草稿项')
        checkMaterial(wantedTask, m, quotes(m.legacyData?.evidenceIds), '读回 ')
      }
    }
  }
  return [...failures]
}

describe('跨行材料字段通过 v8 分项确认和刷新', () => {
  for (const sample of cases) for (const reverse of [false, true]) {
    it(sample.label + (reverse ? '，逆序' : '，顺序'), async () => {
      assert.deepEqual(await replay(sample, reverse), [])
    })
  }
})
