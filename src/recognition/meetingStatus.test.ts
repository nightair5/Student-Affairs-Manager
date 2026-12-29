import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function read(content: string) {
  const g = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '校园通知', projects: [],
    referenceTime: new Date('2026-03-08T10:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(g)).toBe(true)
  expect(g.evidence.every(e => content.includes(e.quote))).toBe(true)
  return { ...g, tasks: tasksOf(g) }
}

const first = '今天17点开会需带笔记本'
const separate = '今天17点开会，请带学生证'
const due = { rawText: '明天10点前', type: 'submission_deadline', normalizedValue: '2026-03-09T10:00:00+08:00' }

describe('a change to a meeting can follow a linked carry instruction', () => {
  for (const quote of [
    first + '，会议取消', separate + '，会议取消', first + '，本次会议已取消',
    first + '，地点在礼堂，会议取消', first + '，改为明天17点开会，会议取消',
    '今天17点开班会时请带笔记本，班会取消',
  ]) it('withdraws the pair only in ' + quote, () => {
    const g = read(quote + '。明天10点前提交报告。')
    expect(g.events).toEqual([])
    expect(g.tasks.map(t => t.title)).toEqual(['提交报告'])
    expect(g.materials.map(m => m.name)).toEqual(['报告'])
    expect(g.timePoints).toMatchObject([due])
    const note = g.ambiguities.find(a => a.field === '取消说明')
    expect(note?.message).toContain('已确认')
    expect(g.evidence.some(e => e.quote === quote && note?.evidenceIds.includes(e.id))).toBe(true)
  })

  it('distinguishes the cancelled meeting from an identically titled one that moved', () => {
    const g = read('下个月2日17点开会需带笔记本，会议取消。下个月3日17点开会请携带学生证，改为下个月5日14点在礼堂开会。')
    expect(g.events).toMatchObject([{ title: '开会', location: '礼堂' }])
    expect(g.materials.map(m => m.name)).toEqual(['学生证'])
    expect(g.timePoints).toMatchObject([{ rawText: '下个月5日14点' }])
    const cancellation = g.ambiguities.find(a => a.field === '取消说明')
    expect(cancellation?.message).toContain('下个月2日17点')
    expect(cancellation?.message).not.toContain('下个月5日')
  })

  it('creates no suggested entities for a cancelled pair alone', () => {
    const g = read(first + '，会议取消。')
    expect([g.events, g.tasks, g.materials, g.timePoints]).toEqual([[], [], [], []])
    expect(g.sourceSummary.requiresAction).toBe(false)
  })

  it('uses the cancellation date to protect a different meeting in the same sentence', () => {
    const g = read(first + '，明天18点开会需带学生证，明天18点的会议取消。')
    expect(g.events).toMatchObject([{ title: '开会', selected: true }])
    expect(g.timePoints).toMatchObject([{ rawText: '今天17点', selected: true }])
    expect(g.tasks).toMatchObject([{ title: '带笔记本', selected: true }])
    expect(g.materials).toMatchObject([{ name: '笔记本', selected: true }])
  })

  it('has no stale event start when a meeting is postponed indefinitely', () => {
    const g = read(first + '，会议延期。')
    expect(g.events).toMatchObject([{ title: '开会', selected: false }])
    expect(g.timePoints).toEqual([])
    expect(g.ambiguities.some(a => a.field === '原活动时间' && a.message.includes('待确认'))).toBe(true)
  })

  for (const [lead, change, value, location = null] of [
    [first, '改为明天17点开会', '2026-03-09T17:00:00+08:00'],
    [separate, '时间改为明天18点', '2026-03-09T18:00:00+08:00'],
    [first, '会议时间改为明天17点', '2026-03-09T17:00:00+08:00'],
    [first, '改到18点', '2026-03-08T18:00:00+08:00'],
    [first, '改为明天17点在南楼开会', '2026-03-09T17:00:00+08:00', '南楼'],
  ] as const) it('keeps only the effective event time after ' + change, () => {
    const quote = lead + '，' + change
    const g = read(quote + '。明天10点前提交报告。')
    const name = lead === separate ? '学生证' : '笔记本'
    expect(g.events).toMatchObject([{ title: '开会', description: quote, location, selected: true }])
    expect(g.tasks).toMatchObject([
      { title: '带' + name, selected: true, timePointTempIds: [] }, { title: '提交报告' },
    ])
    expect(g.timePoints).toMatchObject([{
      tempId: g.events[0].startTimePointTempId, type: 'event_start', selected: true, normalizedValue: value,
    }, due])
    expect(g.materials).toMatchObject([{ name, relatedTaskTempIds: [g.tasks[0].tempId] }, { name: '报告' }])
    const note = g.ambiguities.find(a => a.field === '原活动时间')
    expect(note?.message).toMatch(/今天17点.*不再生效/u)
    expect(g.evidence.some(e => e.quote === quote && note?.evidenceIds.includes(e.id))).toBe(true)
    expect(g.evidence.some(e => g.tasks[0].evidenceIds.includes(e.id) && e.quote.includes('带' + name))).toBe(true)
    expect(g.evidence.some(e => g.materials[0].evidenceIds.includes(e.id) && e.quote.includes(name))).toBe(true)
    if (lead === separate) expect(g.tasks[0].description).toBe('请带学生证')
  })

  it('updates both ends of a range and never gives the task a meeting time', () => {
    const g = read('今天17点至18点开会需带笔记本，改为明天15点至16点开会。')
    expect(g.events).toHaveLength(1)
    expect(g.tasks).toMatchObject([{ title: '带笔记本', timePointTempIds: [] }])
    expect(g.timePoints.map(t => [t.type, t.normalizedValue])).toEqual([
      ['event_start', '2026-03-09T15:00:00+08:00'], ['event_end', '2026-03-09T16:00:00+08:00'],
    ])
  })

  it('keeps the date in a document name out of the correction', () => {
    const g = read('今天17点开会需带4月5日的记录，改到明天17点。')
    expect(g.tasks).toMatchObject([{ title: '带4月5日的记录', timePointTempIds: [] }])
    expect(g.timePoints).toMatchObject([{ rawText: '明天17点' }])
    expect(g.ambiguities.some(a => a.field === '原活动时间' && a.message.includes('4月5日'))).toBe(false)
  })

  it('preserves a second explicit carry directive after rescheduling', () => {
    const g = read(first + '，改为明天17点开会需带学生证。')
    expect(g.events).toHaveLength(1)
    expect(g.timePoints).toMatchObject([{ rawText: '明天17点' }])
    expect(g.tasks.map(t => t.title)).toEqual(['带笔记本', '带学生证'])
    expect(g.materials.map(m => m.name)).toEqual(['笔记本', '学生证'])
  })

  it('keeps tentative changes pending without saying the old time is invalid', () => {
    const g = read(first + '，可能改为明天17点开会。')
    expect(g.events).toMatchObject([{ selected: false }])
    expect(g.timePoints).toMatchObject([{ rawText: '明天17点', normalizedValue: null, selected: false }])
    expect(g.ambiguities.some(a => a.field === '原活动时间')).toBe(false)
  })

  it('keeps only the final affirmed change', () => {
    const g = read(first + '，改为明天17点，又改到后天18点。')
    expect(g.events).toHaveLength(1)
    expect(g.timePoints).toMatchObject([{ rawText: '后天18点' }])
    expect(g.ambiguities.some(a => a.field === '原活动时间' && /今天17点.*明天17点.*不再生效/u.test(a.message))).toBe(true)
  })

  it('keeps the separate task when it names another occasion', () => {
    const g = read('今天17点开会，请带明天活动的学生证，会议取消。')
    expect(g.tasks).toMatchObject([{ title: '带明天活动的学生证', selected: true }])
  })

  for (const suffix of ['会议是否取消？', '会议已取消吗？', '已取消。']) it('asks before removing either suggestion in ' + suffix, () => {
    const g = read(first + '，' + suffix)
    expect(g.events).toMatchObject([{ selected: false }])
    expect(g.tasks).toMatchObject([{ selected: false }])
    expect(g.materials).toMatchObject([{ selected: false }])
    expect(g.ambiguities.some(a => a.field === '取消说明' && a.message.includes('核对'))).toBe(true)
  })

  it('does not silently choose between two meetings', () => {
    const g = read(first + '，明天18点开会需带学生证，会议取消。')
    expect(g.events).toMatchObject([{ selected: false }, { selected: false }])
    expect(g.tasks).toMatchObject([{ selected: false }, { selected: false }])
    expect(g.materials).toMatchObject([{ selected: false }, { selected: false }])
  })

  for (const suffix of [
    '。会议取消', '，明天17点的会议取消', '，其他会议已取消', '，会议签到环节取消',
    '，答辩取消', '，未改为明天17点开会', '，是否改为明天17点开会？',
  ]) it('preserves independent or unasserted statements in ' + suffix, () => {
    const g = read(first + suffix)
    expect(g.events).toMatchObject([{ title: '开会', selected: true }])
    expect(g.tasks).toMatchObject([{ title: '带笔记本', selected: true }])
    expect(g.timePoints).toMatchObject([{ rawText: '今天17点' }])
  })

  for (const prefix of ['今天17点开会', first]) {
    for (const change of ['会议改期至明天16点', '本次会议改为明天16点', '改期到明天16点开会', '会议改期为明天16点']) {
      it('recognizes a named change ' + prefix + '，' + change, () => {
        const g = read(prefix + '，' + change + '。')
        expect(g.events).toMatchObject([{ title: '开会', selected: true }])
        expect(g.timePoints).toMatchObject([{ rawText: '明天16点', normalizedValue: '2026-03-09T16:00:00+08:00' }])
        expect(g.ambiguities.find(a => a.field === '原活动时间')?.message).toContain('今天17点')
      })
    }
    for (const change of ['会议改期', '本次会议延期', '会议改期，具体时间另行通知']) {
      it('requires a new time after ' + prefix + '，' + change, () => {
        const g = read(prefix + '，' + change + '。')
        expect(g.events).toMatchObject([{ title: '开会', selected: false }])
        expect(g.timePoints.map(t => t.normalizedValue)).not.toContain('2026-03-08T17:00:00+08:00')
      })
    }
    for (const change of ['会议未改期', '会议没有改期至明天16点', '会议改期了吗？', '明天的会议取消']) {
      it('does not withdraw for ' + prefix + '，' + change, () => {
        const g = read(prefix + '，' + change + '。')
        expect(g.events).toMatchObject([{ title: '开会', selected: true }])
        expect(g.timePoints).toMatchObject([{ rawText: '今天17点' }])
      })
    }
  }

  it('can match an explicit relative calendar day without making it an all-day appointment', () => {
    const g = read(first + '，明天18点开会需带学生证，明天的会议取消。')
    expect(g.events).toMatchObject([{ title: '开会', selected: true }])
    expect(g.timePoints).toMatchObject([{ rawText: '今天17点', selected: true }])
    expect(g.tasks).toMatchObject([{ title: '带笔记本' }])
    expect(g.materials).toMatchObject([{ name: '笔记本' }])
  })

  it('does not absorb a separate change of subject', () => {
    const g = read(first + '，答辩改为明天17点。')
    expect(g.events.map(e => e.title)).toEqual(['开会', '答辩'])
    expect(g.timePoints.map(t => t.rawText)).toEqual(['今天17点', '明天17点'])
  })

  it('does not link an independent task through a different deadline', () => {
    const g = read('今天17点开会，明天10点前提交报告，会议取消。')
    expect(g.events.map(e => e.title)).toEqual(['开会'])
    expect(g.tasks).toMatchObject([{ title: '提交报告', selected: true }])
    expect(g.timePoints).toMatchObject([{ rawText: '今天17点' }, due])
  })
})
