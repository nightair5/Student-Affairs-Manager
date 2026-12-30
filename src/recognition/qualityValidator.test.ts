import { describe, expect, it, vi } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { annotateRecognitionQuality, validateRecognitionQuality } from './qualityValidator'
import type { RecognitionResult, TimePointSuggestionV2 } from './types'

function recognize(content: string) {
  return buildLocalRecognition({
    sourceType: 'text',
    sourceTitle: '测试通知',
    content,
    referenceTime: new Date('2026-08-08T08:00:00+08:00'),
    timezone: 'Asia/Shanghai',
    projects: [],
    tasks: [],
  })
}

describe('time ambiguity evidence', () => {
  const source = '请于近期提交记录，评审结果稍后公布。'
  const point: TimePointSuggestionV2 = {
    tempId: 'due', type: 'submission_deadline', rawText: '近期', normalizedValue: null, timezone: 'Asia/Shanghai',
    isAllDay: false, precision: 'vague', needsConfirmation: true, relatedTaskTempIds: [], relatedMaterialTempIds: [],
    evidenceIds: ['e1'], confidence: 0.6,
  }
  const resultTime: TimePointSuggestionV2 = { ...point, tempId: 'result', type: 'result_announcement', rawText: '稍后' }
  const question = { id: 'a1', field: '时间', message: '请核对具体时间。', evidenceIds: ['e1'], options: [] }
  const base: RecognitionResult = {
    ...recognize(source), standaloneTasks: [], milestones: [], materials: [], events: [],
    evidence: [{ id: 'e1', sourceId: 's1', field: 'deadline', quote: source }],
    timePoints: [point], ambiguities: [question],
  }

  async function missingTimes(result: RecognitionResult) {
    const worker = await vi.importActual<typeof import('./qualityValidator')>('../../cloudflare/recognition-quality.mjs')
    const report = validateRecognitionQuality(result, source)
    expect(report).toEqual(worker.validateRecognitionQuality(result, source))
    expect(report.validatorVersion).toBe('recognition-quality-2.2.0')
    return report.issues.filter(issue => issue.code === 'MISSING_TIME_AMBIGUITY').map(issue => issue.entityId)
  }

  it('matches each question once, including a generic time followed by a narrower deadline', async () => {
    const both = { ...base, timePoints: [point, resultTime] }
    expect(await missingTimes(both)).toHaveLength(1)
    const deadline = { ...question, id: 'a2', field: '截止时间' }
    expect(await missingTimes({ ...both, ambiguities: [deadline] })).toEqual(['result'])
    expect(await missingTimes({ ...both, ambiguities: [question, deadline] })).toEqual([])
    expect(await missingTimes({ ...both, ambiguities: [deadline, question] })).toEqual([])
  })

  it('requires a supported quote shared by the question and its time', async () => {
    expect(await missingTimes(base)).toEqual([])
    const other = { ...base.evidence[0], id: 'e2', quote: '评审结果稍后公布' }
    expect(await missingTimes({ ...base, evidence: [...base.evidence, other],
      ambiguities: [{ ...question, evidenceIds: ['e2'] }] })).toEqual(['due'])
    for (const quote of ['', ' ', '不存在的时间']) {
      expect(await missingTimes({ ...base, evidence: [{ ...base.evidence[0], quote }] })).toEqual(['due'])
    }
  })

  it.each(['地点', '提交渠道', '报名资格', '结果公布时间'])('rejects a question about %s as a deadline', async field => {
    const unrelated = { ...question, field, message: '请核对此项。' }
    expect(await missingTimes({ ...base, ambiguities: [unrelated] })).toEqual(['due'])
  })
})

describe('Recognition quality validator', () => {
  it('detects missing top-level times and materials without rewriting entities', () => {
    const source = '请于8月20日18:00前提交申请表PDF。'
    const result = recognize(source)
    const incomplete = { ...result, materials: [], timePoints: [] }
    const report = validateRecognitionQuality(incomplete, source)
    expect(report.repairRecommended).toBe(true)
    expect(report.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining(['MISSING_TIMEPOINT', 'MISSING_MATERIAL']))
    expect(incomplete.materials).toEqual([])
    expect(incomplete.timePoints).toEqual([])
  })

  it('rejects dangling references, unsupported evidence and subtask depth greater than one', () => {
    const source = '请提交报名表。'
    const result = recognize(source)
    const parent = result.standaloneTasks[0]
    const invalid = {
      ...result,
      evidence: result.evidence.map((item) => ({ ...item, quote: '不存在的证据', quotedText: '不存在的证据' })),
      standaloneTasks: [
        { ...parent, hierarchyType: 'subtask' as const, parentTempId: 'missing-parent', materialTempIds: ['missing-material'] },
      ],
    }
    const report = validateRecognitionQuality(invalid, source)
    expect(report.valid).toBe(false)
    expect(report.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining([
      'EVIDENCE_NOT_SUPPORTED', 'SUBTASK_DEPTH_EXCEEDED', 'INVALID_REFERENCE',
    ]))
  })

  it('marks vague time with a fabricated value as false precision', () => {
    const source = '请于近期提交材料，具体日期另行通知。'
    const result = recognize(source)
    const time = result.timePoints[0]
    const invalid = {
      ...result,
      timePoints: [{ ...time, precision: 'vague' as const, normalizedValue: '2026-08-31', needsConfirmation: false }],
    }
    const report = validateRecognitionQuality(invalid, source)
    expect(report.issues.some((issue) => issue.code === 'FALSE_PRECISION')).toBe(true)
  })

  it('adds transparent review reasons but does not alter canonical suggestions', () => {
    const source = '8月20日参加培训。'
    const result = recognize(source)
    const incomplete = { ...result, events: [] }
    const report = validateRecognitionQuality(incomplete, source)
    const annotated = annotateRecognitionQuality(incomplete, report)
    expect(annotated.quality.needsHumanReview).toBe(true)
    expect(annotated.quality.reviewReasons.some((reason) => reason.startsWith('MISSING_EVENT'))).toBe(true)
    expect(annotated.standaloneTasks).toEqual(incomplete.standaloneTasks)
  })

  it('accepts a semantic action outside the old verb list when action and object are explicit', () => {
    const source = '入校手续须于周五前办理。'
    const seeded = recognize('请提交入校手续。')
    const task = seeded.standaloneTasks[0]
    const semantic = {
      ...seeded,
      evidence: seeded.evidence.map((item) => ({ ...item, quote: source, quotedText: source })),
      standaloneTasks: [{ ...task, title: '办理入校手续', actionVerb: '办理', actionObject: '入校手续' }],
    }
    expect(validateRecognitionQuality(semantic, source).issues.some((issue) => issue.code === 'FALSE_ACTION')).toBe(false)
  })

  it('detects passive obligations and cutoff dates without inventing entities', () => {
    const source = '身份认证窗口将于8月20日关闭，逾期不再受理。'
    const result = recognize(source)
    const incomplete = {
      ...result,
      sourceSummary: { ...result.sourceSummary, requiresAction: true },
      standaloneTasks: [],
      milestones: [],
      timePoints: [],
    }
    const report = validateRecognitionQuality(incomplete, source)
    expect(report.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining(['MISSING_ACTION', 'MISSING_TIMEPOINT']))
    expect(incomplete.standaloneTasks).toEqual([])
    expect(incomplete.timePoints).toEqual([])
  })

  it('distinguishes required objects from reference-only attachments and event-like words', () => {
    const referenceSource = '附件《培养方案》仅供参考，无需提交。'
    const reference = { ...recognize(referenceSource), materials: [] }
    expect(validateRecognitionQuality(reference, referenceSource).issues.some((issue) => issue.code === 'MISSING_MATERIAL')).toBe(false)

    const materialSource = '入场时须凭校园二维码核验身份。'
    const missingMaterial = { ...recognize(materialSource), materials: [] }
    expect(validateRecognitionQuality(missingMaterial, materialSource).issues.some((issue) => issue.code === 'MISSING_MATERIAL')).toBe(true)

    const reportSource = '请于周五前提交汇报材料。'
    const noEvent = { ...recognize(reportSource), events: [] }
    expect(validateRecognitionQuality(noEvent, reportSource).issues.some((issue) => issue.code === 'MISSING_EVENT')).toBe(false)
  })
})
