import { describe, expect, it } from 'vitest'
import type { ExtractionDraft } from '../types'
import { buildLocalRecognition, recognitionToLegacySuggestions } from './pipeline'
import { tasksOf } from './reviewSelection'
import { reviewPlanInput } from './reviewState'
import { updateReviewItem } from './reviewEdits'
import { updateEventTime } from './reviewEventTime'
import { isRecognitionResult } from './schema'
import { previewTentativeTime } from './tentativeTime'

const prior = '请于5月3日17点前提交研究计划。'
const later = '请于5月25日12点前上传最终报告。'
const created = '2026-03-08T00:00:00.000Z'

function recognizeTiming(line: string, timezone = 'Asia/Shanghai') {
  const content = prior + line + '。' + later
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名阶段通知', projects: [], timezone, referenceTime: new Date(created),
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(ref => content.includes(ref.quotedText ?? ref.quote))).toBe(true)
  const tasks = tasksOf(result)
  for (const [title, time] of [['提交研究计划', '05-03T17:00'], ['上传最终报告', '05-25T12:00']]) {
    const task = tasks.find(t => t.title === title)
    expect(task?.selected).toBe(true)
    const point = result.timePoints.find(p => p.tempId === task?.timePointTempIds[0])
    expect(point?.normalizedValue).toContain(time)
    expect(point).toMatchObject({ selected: true, needsConfirmation: false })
  }
  const draft: ExtractionDraft = {
    id: 'check', sourceId: 'notice', status: '待确认', workflowStatus: 'needs_review', createdAt: created, updatedAt: created,
    recognitionResult: result, items: recognitionToLegacySuggestions(result).map(suggestion => ({
      id: 'item-' + suggestion.id, suggestion, selected: true, status: '待确认', updatedAt: created,
    })),
  }
  return { content, result, tasks, draft, event: result.events[0], points: result.timePoints.slice(1, -1) }
}

describe('local timing qualifications follow the field that is uncertain', () => {
  it.each([
    '答辩暂定于5月12日14点举行，具体时间另行通知',
    '答辩拟于5月12日14点举行',
    '暂定5月12日14点参加答辩',
    '5月12日14点暂定为答辩时间',
    '请于5月12日14点参加答辩（暂定）',
    '请于5月12日14点参加答辩，时间另行通知',
    '请于5月12日14点参加答辩，答辩时间另行通知',
    '答辩暂定于5月12日14点举行，地点待定',
  ])('shows the source and offers an exact clock for explicit adoption only in %s', line => {
    const { result, draft, content, event, points } = recognizeTiming(line)
    expect(result.events).toHaveLength(1)
    expect(event).toMatchObject({ selected: false, description: line })
    expect(points).toHaveLength(1)
    const [point] = points
    expect(point).toMatchObject({
      tempId: event.startTimePointTempId, rawText: '5月12日14点', normalizedValue: null, precision: 'vague',
      isAllDay: false, needsConfirmation: true, selected: false,
    })
    expect(result.evidence.some(ref => point.evidenceIds.includes(ref.id) && ref.quote === line)).toBe(true)
    expect(previewTentativeTime(draft, content, point.tempId)).toMatchObject({
      kind: 'event', eventId: event.tempId, endpoint: 'start', pointId: point.tempId, quote: line, timezone: 'Asia/Shanghai',
      value: '2026-05-12T14:00', normalizedValue: '2026-05-12T14:00:00+08:00',
    })
    expect(reviewPlanInput(draft, []).selection?.eventTempIds).toEqual([])
    event.selected = true
    expect(reviewPlanInput(draft, []).error).toBeTruthy()
    const changed = updateEventTime(draft, [], event.tempId, 'start', '2026-05-12T14:00', created)
    expect(changed.error).toBe('')
    expect(reviewPlanInput(changed.draft, []).selection?.eventTempIds).toEqual([event.tempId])
    expect(previewTentativeTime(changed.draft, content, point.tempId)).toBeUndefined()
  })

  it('keeps both ends of a provisional range and the location note', () => {
    const { draft, result, content, points, event } = recognizeTiming('拟于5月12日14点至16点参加答辩，地点另行通知')
    expect(event.selected).toBe(false)
    expect(points.map(point => [point.type, point.rawText, point.selected, point.normalizedValue])).toEqual([
      ['event_start', '5月12日14点', false, null], ['event_end', '16点', false, null],
    ])
    expect(points.map(p => previewTentativeTime(draft, content, p.tempId)?.value)).toEqual([
      '2026-05-12T14:00', '2026-05-12T16:00',
    ])
    expect(result.ambiguities.some(a => a.field === '活动地点')).toBe(true)
  })

  it.each(['答辩定于5月12日，具体时刻另行通知', '答辩拟于5月12日举行', '参加答辩，时间另行通知', '答辩，时间另行通知', '答辩（时间另行通知）'])(
    'does not invent a clock for %s', line => {
      const { result, draft, content, event, points } = recognizeTiming(line)
      expect(result.events).toHaveLength(1)
      expect(event).toMatchObject({ selected: false, description: line })
      expect(points).toMatchObject([{ needsConfirmation: true, selected: false, normalizedValue: null }])
      expect(previewTentativeTime(draft, content, points[0].tempId)).toBeUndefined()
    },
  )

  it.each(['面试地点另行通知', '地点另行通知', '教室待定', '（地点另行通知）', '（教室待定）', '(面试地点另行通知)'])(
    'does not turn a venue note into a second event or clock in %s', note => {
      const line = '请于5月11日10:00参加面试' + (/^[（(]/u.test(note) ? '' : '，') + note
      const { result, points, event } = recognizeTiming(line)
      expect(result.events).toHaveLength(1)
      expect(event).toMatchObject({ selected: true, title: '参加面试', description: line })
      expect(points).toMatchObject([{ type: 'event_start', selected: true, needsConfirmation: false, normalizedValue: '2026-05-11T10:00:00+08:00' }])
      expect(result.ambiguities.map(a => a.field)).toEqual(['活动地点'])
    },
  )

  it.each(['（材料另行通知）', '，材料清单另行通知', '（提交材料待定）'])('preserves the form and deadline for %s', suffix => {
    const line = '请于5月10日前提交申请表' + suffix
    const { tasks, points, result } = recognizeTiming(line)
    expect(tasks).toHaveLength(3)
    expect(tasks[1]).toMatchObject({ title: '提交申请表', description: line, selected: true })
    expect(points).toMatchObject([{ type: 'submission_deadline', normalizedValue: '2026-05-10', needsConfirmation: false, selected: true }])
    expect(result.materials.filter(m => m.relatedTaskTempIds.includes(tasks[1].tempId)).map(m => m.name)).toEqual(['申请表'])
  })

  it.each(['，地点暂定实验楼', '，若有变化另行通知', '，另行通知', '（如有变动另行通知）'])(
    'keeps a firm date when no actual time change is stated in %s', suffix => {
      const { event, points } = recognizeTiming('请于5月12日14点参加答辩' + suffix)
      expect(event.selected).toBe(true)
      expect(points).toMatchObject([{ rawText: '5月12日14点', selected: true, needsConfirmation: false }])
    },
  )

  it.each(['答辩地点另行通知', '面试资料另行通知'])('does not make a new event from an unrelated pending note in %s', note => {
    const { result, points, event } = recognizeTiming('请于5月12日14点参加讲座，' + note)
    expect(result.events).toHaveLength(1)
    expect(event).toMatchObject({ title: '参加讲座', selected: true, description: '请于5月12日14点参加讲座' })
    expect(points).toHaveLength(1)
  })

  it.each(['请于5月12日14点参加答辩，5月15日10点面试地点另行通知', '请于5月12日14点参加答辩，参加面试地点另行通知'])(
    'does not drop an explicitly stated second event in %s', line => {
      const { result } = recognizeTiming(line)
      expect(result.events).toHaveLength(2)
      expect(result.events[1].description).toContain('面试')
    },
  )

  it('retains both uncertainties when time and location are jointly pending', () => {
    const { result, event, points } = recognizeTiming('请于5月12日14点参加答辩，时间与地点另行通知')
    expect(event.selected).toBe(false)
    expect(points).toMatchObject([{ selected: false, needsConfirmation: true }])
    expect(result.ambiguities.some(a => a.field === '活动地点')).toBe(true)
  })

  it('retains a pending deadline without turning an adjacent task into an event', () => {
    const { tasks, points } = recognizeTiming('请提交申请表，时间另行通知')
    expect(tasks[1].description).toBe('请提交申请表，时间另行通知')
    expect(points).toMatchObject([{ type: 'submission_deadline', normalizedValue: null, needsConfirmation: true }])
  })

  it('lets the reviewer adopt a proposed deadline while preserving its raw text', () => {
    const { content, draft, points } = recognizeTiming('拟于5月12日17:00前提交作品', 'America/New_York')
    const item = draft.items[1]
    const point = points[0]
    expect(item.suggestion.deadline).toBe('')
    expect(reviewPlanInput(draft, []).error).toBeTruthy()
    const preview = previewTentativeTime(draft, content, point.tempId)
    expect(preview).toMatchObject({ kind: 'task', itemId: item.id, value: '2026-05-12T17:00', normalizedValue: '2026-05-12T17:00:00-04:00' })
    const applied = updateReviewItem(draft, item.id, { deadline: preview!.value })
    expect(reviewPlanInput(applied, []).error).toBe('')
    expect(applied.recognitionResult?.timePoints[1].rawText).toBe('5月12日17:00前')
    expect(previewTentativeTime(applied, content, point.tempId)).toBeUndefined()
    expect(previewTentativeTime(updateReviewItem(applied, item.id, { deadline: '' }), content, point.tempId)).toBeUndefined()
  })

  it('does not offer a shortcut without an exact, uniquely evidenced local clock', () => {
    const { content, draft, points } = recognizeTiming('答辩暂定于5月12日14点举行')
    const id = points[0].tempId
    for (const altered of ['', content + content, content.replace('12日', '19日')]) {
      expect(previewTentativeTime(draft, altered, id)).toBeUndefined()
    }
    expect(previewTentativeTime({ ...draft, workflowStatus: 'archived' }, content, id)).toBeUndefined()
    draft.recognitionResult!.modelName = 'remote-model'
    expect(previewTentativeTime(draft, content, id)).toBeUndefined()
    for (const line of ['答辩暂定于5月12日中午举行', '答辩暂定于5月12日14点左右举行', '面试暂定于明天14点举行', '面试暂定于11月1日1:30举行', '面试暂定于3月8日2:30举行']) {
      const test = recognizeTiming(line, 'America/New_York')
      expect(test.points).toHaveLength(1)
      expect(previewTentativeTime(test.draft, test.content, test.points[0].tempId)).toBeUndefined()
    }
  })
})

describe('a time that has been superseded must never be offered for adoption', () => {
  it.each([
    ['原定于5月12日14点的答辩已推迟', '答辩'],
    ['原定5月12日14点的答辩延期，具体时间另行通知', '答辩'],
    ['5月12日14点的面试延期', '面试'],
    ['答辩暂定于5月12日14点举行，现延期', '答辩'],
  ])('retires the original date of %s', (line, title) => {
    const { points, result, event, draft, content } = recognizeTiming(line)
    expect(event).toMatchObject({ title, selected: false })
    expect(result.ambiguities.some(note => note.field === '原活动时间' && note.message.includes('5月12日14点'))).toBe(true)
    for (const point of points) {
      expect(point.normalizedValue).toBeNull()
      expect(previewTentativeTime(draft, content, point.tempId)).toBeUndefined()
    }
  })
  it.each([
    '答辩暂定于5月12日14点举行。现确定为5月13日15点',
    '答辩暂定5月12日14点，现定于5月13日15点',
    '原定5月12日14点的答辩延期至5月13日15点',
  ])('uses only the explicitly confirmed replacement in %s', line => {
    const { event, points, result } = recognizeTiming(line)
    expect(points).toMatchObject([{ selected: true, normalizedValue: '2026-05-13T15:00:00+08:00' }])
    expect(event).toMatchObject({ title: '答辩', selected: true })
    expect(result.ambiguities.some(n => n.field === '原活动时间')).toBe(true)
  })
  it.each(['答辩5月12日14点举行，不延期', '5月12日14点的答辩不延期', '答辩5月12日14点举行。面试现定于5月13日15点'])(
    'does not withdraw a valid date in %s', line => {
      const { points } = recognizeTiming(line)
      expect(points[0]).toMatchObject({ selected: true, normalizedValue: '2026-05-12T14:00:00+08:00' })
    })
})

describe('conflicting cues stay available for manual review', () => {
  it.each([
    ['答辩暂定于北京时间5月12日14点举行', 'America/New_York'],
    ['请于北京时间5月12日14点参加面试', 'America/New_York'],
    ['答辩暂定于5月12日14点结束', 'Asia/Shanghai'],
    ['面试将于5月12日14点结束', 'Asia/Shanghai'],
  ])('does not set an unsupported start for %s', (line, zone) => {
    const { points, event, draft, result, content } = recognizeTiming(line, zone)
    expect(event.selected).toBe(false)
    expect(points[0]).toMatchObject({ normalizedValue: null, selected: false, needsConfirmation: true })
    expect(previewTentativeTime(draft, content, points[0].tempId)).toBeUndefined()
    expect(result.ambiguities.some(note => /时区|结束时间/u.test(note.message))).toBe(true)
  })
  it('still offers a matching Beijing clock in the local zone after review', () => {
    const { points, draft, event, content } = recognizeTiming('答辩暂定于北京时间5月12日14点举行')
    expect(event.selected).toBe(false)
    expect(previewTentativeTime(draft, content, points[0].tempId)?.value).toBe('2026-05-12T14:00')
  })
  it.each(['，地点另行通知', '（地点待定）'])('clears only the contradicted venue %s', tail => {
    const { event } = recognizeTiming('请于5月12日14点在综合楼参加答辩' + tail)
    expect(event).toMatchObject({ selected: true, location: null })
    expect(event.description).toContain('综合楼')
  })
  it.each(['start', 'end'] as const)('does not offer stale range shortcuts after changing the %s', endpoint => {
    const { draft, content, points, event } = recognizeTiming('答辩暂定于5月12日14点至16点举行')
    const index = endpoint === 'start' ? 0 : 1
    const change = (value: string) => updateEventTime(draft, [], event.tempId, endpoint, value, created).draft
    const same = change(previewTentativeTime(draft, content, points[index].tempId)!.value)
    expect(previewTentativeTime(same, content, points[1 - index].tempId)).toBeDefined()
    const changed = change('2026-05-11T13:00')
    expect(previewTentativeTime(changed, content, points[1 - index].tempId)).toBeUndefined()
  })
})
