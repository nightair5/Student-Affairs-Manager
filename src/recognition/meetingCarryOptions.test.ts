import { describe, expect, it } from 'vitest'
import type { ExtractionDraft } from '../types'
import { buildLocalRecognition, recognitionToLegacySuggestions } from './pipeline'
import { tasksOf } from './reviewSelection'
import { materialChoices, reviewPlanInput, setTaskSelection, toggleReviewMaterial } from './reviewState'
import { isRecognitionResult } from './schema'

function recognize(content: string) {
  const referenceTime = new Date('2026-03-08T08:00:00+08:00')
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知', referenceTime, timezone: 'Asia/Shanghai', projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  for (const ref of result.evidence) expect(content).toContain(ref.quote)
  const tasks = tasksOf(result)
  const now = referenceTime.toISOString()
  const draft: ExtractionDraft = {
    id: 'carry', sourceId: 'notice', recognitionResult: result, status: '待确认', createdAt: now, updatedAt: now,
    items: recognitionToLegacySuggestions(result).map(suggestion => ({
      suggestion, id: suggestion.id, status: '待确认', updatedAt: now,
      selected: tasks.find(t => t.tempId === suggestion.id)?.selected,
    })),
  }
  return { ...result, tasks, draft, input: reviewPlanInput(draft, []) }
}

describe('meeting materials and student choice', () => {
  it.each([
    ['开会需带学生证或身份证', ['学生证', '身份证']],
    ['开会，需带学生证或身份证', ['学生证', '身份证']],
    ['开会时请带学生证或者身份证', ['学生证', '身份证']],
    ['开会需带学生证、身份证（二选一）', ['学生证', '身份证']],
    ['开会时请携带笔记本或学生证', ['笔记本', '学生证']],
    ['开会，需带笔记本或学生证', ['笔记本', '学生证']],
  ] as const)('leaves the choice to the student in %s', (body, names) => {
    const r = recognize('今天17点' + body + '。')
    expect(r.events).toMatchObject([{ title: '开会', selected: true }])
    expect(r.tasks).toMatchObject([{ selected: true, inferenceLevel: 'explicit', timePointTempIds: [] }])
    const [task] = r.tasks
    expect(r.timePoints).toMatchObject([{ type: 'event_start', rawText: '今天17点' }])
    expect(task.materialTempIds).toEqual(r.materials.map(m => m.tempId))
    expect(r.materials.map(m => m.name)).toEqual(names)
    expect(materialChoices(r.draft, task.tempId)).toEqual([r.materials])
    for (const material of r.materials) {
      expect(material).toMatchObject({ required: false, selected: false, relatedTaskTempIds: [task.tempId] })
      expect(r.evidence.some(e => material.evidenceIds.includes(e.id) && e.quote.includes(material.name))).toBe(true)
    }
    expect(r.input.error).toContain('选一项')
    const [first, second] = r.materials
    const a = toggleReviewMaterial(r.draft, first.tempId, true)
    expect(reviewPlanInput(a, []).selection?.materialTempIds).toEqual([first.tempId])
    const b = toggleReviewMaterial(a, second.tempId, true)
    const input = reviewPlanInput(b, [])
    expect(input.error).toBe('')
    expect(input.selection).toMatchObject({
      taskTempIds: [task.tempId], materialTempIds: [second.tempId],
      eventTempIds: [r.events[0].tempId], timePointTempIds: [r.timePoints[0].tempId],
    })
    expect(b.items[0].suggestion.materials).toEqual([second.name])
    expect(reviewPlanInput(b, [], b.items[0].id).selection?.timePointTempIds).toEqual([])
  })

  it.each(['开会可以带笔记本', '开会时可带笔记本', '开会，可以带笔记本', '开会，可携带笔记本'])(
    'keeps optional equipment out of the default plan in %s', body => {
      const r = recognize('今天17点' + body + '。')
      expect(r.events).toMatchObject([{ title: '开会', selected: true }])
      expect(r.tasks).toMatchObject([{ selected: false, inferenceLevel: 'optional_suggestion', timePointTempIds: [] }])
      expect(r.materials).toMatchObject([{ name: '笔记本', selected: false, relatedTaskTempIds: [r.tasks[0].tempId] }])
      expect(r.input.error).toBe('')
      expect(r.input.selection).toMatchObject({
        taskTempIds: [], materialTempIds: [], eventTempIds: [r.events[0].tempId], timePointTempIds: [r.timePoints[0].tempId],
      })
      const on = setTaskSelection(r.draft, r.draft.items[0].id, true)
      expect(reviewPlanInput(on, []).selection).toMatchObject({
        taskTempIds: [r.tasks[0].tempId], materialTempIds: [r.materials[0].tempId], timePointTempIds: [r.timePoints[0].tempId],
      })
    },
  )

  it.each(['平板电脑', '黑色签字笔', '折叠伞'])('never makes permission to bring %s mandatory', item => {
    const r = recognize('今天17点开会时可以带' + item + '。')
    expect(r.events).toMatchObject([{ title: '开会', selected: true }])
    expect(r.tasks).toMatchObject([{ title: '带' + item, selected: false, timePointTempIds: [] }])
    expect(r.input.selection?.materialTempIds).toEqual([])
    expect(r.timePoints.map(t => t.type)).toEqual(['event_start'])
  })

  it('respects a restricted audience even with an optional carry task', () => {
    const r = recognize('今天17点开会可以带笔记本。仅限入围学生参加。')
    expect(r.events).toMatchObject([{ title: '开会', selected: false }])
    expect(r.tasks).toMatchObject([{ selected: false }])
    expect(r.input.selection?.eventTempIds).toEqual([])
  })

  it('retains a teacher’s instruction addressed to students', () => {
    const r = recognize('今天17点开会，老师请同学们带学生证或身份证。')
    expect(r.tasks).toMatchObject([{ title: '带学生证或身份证', selected: true }])
    expect(r.materials.map(m => m.name)).toEqual(['学生证', '身份证'])
  })

  it('keeps a short 自带 note attached to the appointment', () => {
    const content = '今天17点开会，可自带笔记本。'
    const r = recognize(content)
    expect(r.events).toMatchObject([{ description: content, selected: true }])
    expect(r.tasks).toEqual([])
    expect(r.materials).toEqual([])
  })

  it.each(['下次活动的学生证', '明天培训的笔记本', '其他比赛的学生证'])(
    'keeps %s even if the adjacent meeting was cancelled', object => {
      const r = recognize('今天17点开会，请带' + object + '，会议取消。')
      expect(r.events).toEqual([])
      expect(r.tasks).toMatchObject([{ title: '带' + object, selected: true, timePointTempIds: [] }])
      expect(r.timePoints).toEqual([])
    },
  )

  it.each(['，需带学生证或身份证', '，可以带笔记本', '需带笔记本或学生证', '时可带笔记本'])(
    'removes %s when its meeting is cancelled', instruction => {
      const r = recognize('今天17点开会' + instruction + '，会议取消。')
      expect(r.events).toEqual([])
      expect(r.tasks).toEqual([])
      expect(r.materials).toEqual([])
      expect(r.timePoints).toEqual([])
    },
  )

  it('only asks for one document if the optional task was activated', () => {
    const r = recognize('今天17点开会可以带学生证或身份证。')
    expect(r.input.error).toBe('')
    expect(r.input.selection?.eventTempIds).toEqual([r.events[0].tempId])
    expect(r.tasks).toMatchObject([{ selected: false }])
    const on = setTaskSelection(r.draft, r.draft.items[0].id, true)
    expect(reviewPlanInput(on, []).error).toContain('选一项')
    const chosen = toggleReviewMaterial(on, r.materials[1].tempId, true)
    expect(reviewPlanInput(chosen, []).selection?.materialTempIds).toEqual([r.materials[1].tempId])
  })

  it('preserves the meeting venue and an independent report deadline', () => {
    const r = recognize('今天17点开会需带学生证或身份证，地点在礼堂。明天10点前提交报告。')
    expect(r.events).toMatchObject([{ title: '开会', location: '礼堂' }])
    expect(r.timePoints.map(t => [t.type, t.rawText])).toEqual([['event_start', '今天17点'], ['submission_deadline', '明天10点前']])
    expect(r.tasks).toMatchObject([{ timePointTempIds: [] }, { title: '提交报告', timePointTempIds: [r.timePoints[1].tempId] }])
    expect(r.materials.map(m => m.relatedTaskTempIds)).toEqual([[r.tasks[0].tempId], [r.tasks[0].tempId], [r.tasks[1].tempId]])
    const report = reviewPlanInput(r.draft, [], r.draft.items[1].id)
    expect(report.selection?.materialTempIds).toEqual([r.materials[2].tempId])
  })

  it.each([
    '今天17点开会可以带来启发。', '今天17点开会时可以带来启发。',
    '老师今天17点开会，需带笔记本。', '今天17点不开会，需带学生证或身份证。',
    '今天17点开会时是否可带学生证？', '今天17点开会时可以不带学生证。', '今天17点开会时老师需带学生证。',
    '今天17点开会可以带笔记本吗？', '今天17点开会时需携带的学生证或身份证。',
    '今天17点不开会需带学生证或身份证。', '今天17点老师开会可以带笔记本。',
    '今天17点开会无需携带学生证或身份证。', '今天17点开会时请勿带笔记本。',
  ])('does not create student obligations from %s', content => {
    const r = recognize(content)
    expect(r.events).toEqual([])
    expect(r.tasks).toEqual([])
    expect(r.materials).toEqual([])
  })

  it.each([
    '可以带笔记本吗？', '是否可以带笔记本？', '不可带笔记本。', '可以不带笔记本。', '不能带学生证。',
    '老师需带学生证或身份证。', '工作人员要带笔记本。', '无需带学生证或身份证。',
  ])('protects the appointment but not a spurious carry task in %s', suffix => {
    const r = recognize('今天17点开会，' + suffix)
    expect(r.events).toMatchObject([{ title: '开会', selected: true }])
    expect(r.tasks).toEqual([])
    expect(r.materials).toEqual([])
  })
})
