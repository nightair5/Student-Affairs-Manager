import { describe, expect, it } from 'vitest'
import type { ExtractionDraft } from '../types'
import { buildLocalRecognition, recognitionToLegacySuggestions } from './pipeline'
import { tasksOf } from './reviewSelection'
import { reviewPlanInput, setTaskSelection } from './reviewState'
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
    id: 'attendance', sourceId: 'notice', recognitionResult: result, status: '待确认', createdAt: now, updatedAt: now,
    items: recognitionToLegacySuggestions(result).map(suggestion => ({
      suggestion, id: suggestion.id, status: '待确认', updatedAt: now,
      selected: tasks.find(t => t.tempId === suggestion.id)?.selected,
    })),
  }
  return { ...result, tasks, draft, input: reviewPlanInput(draft, []) }
}

describe('an attendance condition, a required answer and an open question', () => {
  it.each([
    '若参加请带学生证', '如参加答辩请带学生证', '如果参加，请带学生证',
    '若参加则带学生证', '参加者请带学生证', '参加答辩时请带学生证', '参加答辩者需带学生证',
    '参加答辩的同学请带学生证', '若参加明天14点的答辩，请带学生证',
  ])('keeps the task, material and condition together in %s', quote => {
    const r = recognize(quote + '。')
    expect(r.events).toEqual([])
    expect(r.tasks).toMatchObject([{ title: '带学生证', description: quote, selected: false, timePointTempIds: [] }])
    expect(r.materials).toMatchObject([{ name: '学生证', selected: false, relatedTaskTempIds: [r.tasks[0].tempId] }])
    expect(r.evidence.some(e => e.quote === quote && r.tasks[0].evidenceIds.includes(e.id))).toBe(true)
    expect(r.input.selection?.taskTempIds).toEqual([])
    const on = setTaskSelection(r.draft, r.draft.items[0].id, true)
    expect(reviewPlanInput(on, []).selection).toMatchObject({
      taskTempIds: [r.tasks[0].tempId], materialTempIds: [r.materials[0].tempId], timePointTempIds: [],
    })
  })

  it('only uses a deadline from the request following the condition', () => {
    const r = recognize('若参加明天14点的答辩请于今天17点前提交申请表。请上传个人照片。')
    expect(r.events).toEqual([])
    expect(r.tasks).toMatchObject([{ title: '提交申请表', selected: false }, { title: '上传个人照片', selected: true }])
    expect(r.timePoints).toMatchObject([{
      type: 'submission_deadline', rawText: '今天17点前', normalizedValue: '2026-03-08T17:00:00+08:00',
      relatedTaskTempIds: [r.tasks[0].tempId],
    }])
    expect(r.input.selection?.taskTempIds).toEqual([r.tasks[1].tempId])
  })

  it.each([
    ['不参加也要回复', true], ['即使不参加，也要回复', true],
    ['无论是否参加都要回复', true], ['参加或不参加都请回复', true],
    ['不参加也要回复是否参加', true], ['若不参加请回复', false],
    ['不参加请回复', false], ['不参加的同学请回复', false], ['不参加答辩也要回复', true], ['若参加请回复', false],
  ] as const)('keeps the scope of the answer in %s', (quote, selected) => {
    const r = recognize(quote + '。')
    expect(r.events).toEqual([])
    expect(r.tasks).toMatchObject([{ title: '回复是否参加', selected, description: quote }])
    expect(r.materials).toEqual([])
    expect(r.input.selection?.taskTempIds).toEqual(selected ? [r.tasks[0].tempId] : [])
  })

  it('separates the universal reply from the conditional document', () => {
    const r = recognize('若参加请带学生证，不参加也请于今天17点前回复参会意向。')
    expect(r.events).toEqual([])
    expect(r.tasks).toMatchObject([
      { title: '带学生证', selected: false, timePointTempIds: [] },
      { title: '回复参会意向', selected: true },
    ])
    expect(r.timePoints).toMatchObject([{ type: 'task_deadline', rawText: '今天17点前', relatedTaskTempIds: [r.tasks[1].tempId] }])
    expect(r.input.selection).toMatchObject({ taskTempIds: [r.tasks[1].tempId], materialTempIds: [] })
  })

  it.each([
    '是否参加答辩？', '我能参加答辩吗？', '答辩需要带学生证吗？', '答辩需携带身份证吗？',
    '答辩是否需要带学生证？', '参加答辩要带学生证吗？', '请问是否参加答辩？',
    '答辩要带什么材料？', '若参加请带学生证吗？', '如参加，需带学生证吗？',
    '老师若参加答辩请带学生证。', '不参加答辩，无需回复。', '若参加答辩，无须带学生证。',
    '不参加也要回复吗？', '我不参加答辩。', '不参加答辩。', '不参加无需回复。', '不参加可以不回复。', '若参加请由老师提交材料。',
  ])('does not make the reader attend, prepare or reply in %s', content => {
    const r = recognize(content)
    expect(r.events).toEqual([])
    expect(r.tasks).toEqual([])
    expect(r.materials).toEqual([])
    expect(r.timePoints).toEqual([])
  })

  it.each([
    '明天14点的答辩需要带学生证吗？', '今天17点答辩是否需要带学生证？', '明天答辩需携带身份证吗？',
    '参加后天15点的说明会要带学生证吗？', '请问明天的培训是否需要带笔记本？',
  ])('does not convert a date in a question into an appointment in %s', content => {
    const r = recognize(content)
    expect(r.events).toEqual([])
    expect(r.tasks).toEqual([])
    expect(r.timePoints).toEqual([])
    expect(r.materials).toEqual([])
  })

  it.each(['是否需要带学生证', '是否要带后天15点的讲座签到表', '后天15点的答辩是否需要带学生证'])(
    'keeps the document inside a timed question about %s', question => {
      const r = recognize('请于明天18点前确认' + question + '。')
      expect(r.tasks).toMatchObject([{ title: '确认' + question, selected: true }])
      expect(r.events).toEqual([])
      expect(r.timePoints).toMatchObject([{ type: 'task_deadline', rawText: '明天18点前' }])
      expect(r.materials).toEqual([])
    },
  )

  it.each(['可带', '可以带', '可携带'])('keeps permission conditional on attendance for %s', permission => {
    const quote = '若参加明天14点的答辩，' + permission + '笔记本'
    const r = recognize(quote + '。')
    expect(r.tasks).toMatchObject([{ selected: false, description: quote, inferenceLevel: 'optional_suggestion' }])
    expect(r.events).toEqual([])
    expect(r.timePoints).toEqual([])
    expect(r.materials).toMatchObject([{ name: '笔记本', selected: false }])
    expect(r.input.selection?.materialTempIds).toEqual([])
  })

  for (const meeting of ['班会', '会议', '例会']) {
    it.each(['，需携带', '，请带', '时请带', '需携带', '，可以带', '时可带'])(
      'keeps supplies independent of a conditional ' + meeting + ' for %s', verb => {
        const quote = '若参加明天14点的' + meeting + verb + '学生证'
        const r = recognize(quote + '，不参加也请于今天17点前回复参会意向。')
        expect(r.events).toEqual([])
        expect(r.tasks).toMatchObject([
          { selected: false, description: quote, timePointTempIds: [] },
          { selected: true, title: '回复参会意向' },
        ])
        expect(r.materials).toMatchObject([{ name: '学生证', selected: false }])
        expect(r.timePoints).toMatchObject([{ rawText: '今天17点前' }])
        expect(r.input.selection?.materialTempIds).toEqual([])
      },
    )
  }

  it.each([
    '老师若参加答辩，请带评分表。', '指导教师若参加明天的答辩，请携带评审记录。',
    '若参加明天的班会，指导教师请带评分表。', '若参加答辩，请指导教师带评分表。',
    '老师若参加答辩请带评分表。请同学们明天18点前提交报告。',
  ])('does not assign a teacher’s conditional material to a student in %s', content => {
    const r = recognize(content)
    expect(r.events).toEqual([])
    expect(r.tasks.map(t => t.title)).toEqual(content.includes('提交报告') ? ['提交报告'] : [])
    expect(r.materials.map(m => m.name)).toEqual(content.includes('提交报告') ? ['报告'] : [])
  })

  it.each(['老师若参加答辩，请同学们带学生证', '指导教师若参加明天的班会，学生请带学生证'])(
    'retains a conditional action explicitly addressed to students in %s', quote => {
      const r = recognize(quote + '。')
      expect(r.events).toEqual([])
      expect(r.tasks).toMatchObject([{ title: '带学生证', selected: false, description: quote }])
      expect(r.materials).toMatchObject([{ name: '学生证', selected: false }])
      expect(r.timePoints).toEqual([])
    },
  )

  it('keeps a standalone scheduled event and later request separate', () => {
    const r = recognize('请明天14点参加答辩。若参加讲座请带学生证。')
    expect(r.events).toMatchObject([{ title: '参加答辩', selected: true }])
    expect(r.timePoints).toMatchObject([{ type: 'event_start', rawText: '明天14点' }])
    expect(r.tasks).toMatchObject([{ title: '带学生证', selected: false, timePointTempIds: [] }])
  })

  it('can attach a physical item to a conditional instruction without scheduling attendance', () => {
    const r = recognize('若参加培训请带笔记本。')
    expect(r.events).toEqual([])
    expect(r.tasks).toMatchObject([{ title: '带笔记本', selected: false }])
    expect(r.materials).toMatchObject([{ name: '笔记本', selected: false, relatedTaskTempIds: [r.tasks[0].tempId] }])
  })

  it.each(['请回复是否参加。', '请确认是否需要带学生证。', '请确认是否参加答辩。', '请确认答辩是否需要带学生证。'])(
    'preserves a real instruction to answer a question in %s', content => {
      const r = recognize(content)
      expect(r.tasks).toMatchObject([{ title: content.slice(1, -1), selected: true }])
      expect(r.events).toEqual([])
      expect(r.materials).toEqual([])
    },
  )
})
