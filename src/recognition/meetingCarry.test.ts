import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function recognize(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai', projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  for (const ref of result.evidence) expect(content).toContain(ref.quote)
  return { ...result, tasks: tasksOf(result) }
}

describe('a meeting and an explicit instruction to bring something', () => {
  it.each([
    ['开会需带笔记本', '开会', '带笔记本', '笔记本'],
    ['开会请携带报名表', '开会', '携带报名表', '报名表'],
    ['开会时请带笔记本', '开会', '带笔记本', '笔记本'],
    ['开个会请带上笔记本', '开会', '带上笔记本', '笔记本'],
    ['开班会时请带签到表', '班会', '带签到表', '签到表'],
    ['开会时请带4月5日记录', '开会', '带4月5日记录', '4月5日记录'],
    ['开会时请带上月的记录', '开会', '带上月的记录', '上月的记录'],
    ['在礼堂召开会议时请带学生证', '会议', '带学生证', '学生证'],
  ])('preserves both actions and their own evidence in %s', (body, meeting, title, name) => {
    const quote = '今天17点' + body
    const r = recognize(quote + '。')
    expect(r.events).toMatchObject([{ title: meeting, selected: true }])
    expect(r.tasks).toMatchObject([{ title, description: quote, selected: true, timePointTempIds: [] }])
    expect(r.materials).toMatchObject([{ name, relatedTaskTempIds: [r.tasks[0].tempId] }])
    expect(r.tasks[0].materialTempIds).toEqual([r.materials[0].tempId])
    expect(r.timePoints).toMatchObject([{
      tempId: r.events[0].startTimePointTempId, type: 'event_start', rawText: '今天17点',
      normalizedValue: '2026-03-08T17:00:00+08:00',
    }])
    expect(r.evidence.some(e => r.tasks[0].evidenceIds.includes(e.id) && e.quote === quote)).toBe(true)
    expect(r.evidence.some(e => r.materials[0].evidenceIds.includes(e.id) && e.quote.includes(name))).toBe(true)
  })

  it('keeps a carry list together and a separate deadline on its own task', () => {
    const r = recognize('今天17点至18点在礼堂开会时请带笔记本、学生证，明天10点前提交报告。')
    expect(r.events).toMatchObject([{ title: '开会', location: '礼堂' }])
    expect(r.timePoints.map(t => [t.type, t.rawText])).toEqual([
      ['event_start', '今天17点'], ['event_end', '18点'], ['submission_deadline', '明天10点前'],
    ])
    expect(r.tasks).toMatchObject([
      { title: '带笔记本、学生证', timePointTempIds: [] },
      { title: '提交报告', timePointTempIds: [r.timePoints[2].tempId] },
    ])
    expect(r.materials.map(m => [m.name, m.relatedTaskTempIds])).toEqual([
      ['笔记本', [r.tasks[0].tempId]], ['学生证', [r.tasks[0].tempId]], ['报告', [r.tasks[1].tempId]],
    ])
  })

  it('retains the meeting audience on the carry instruction only', () => {
    const r = recognize('入围团队请于今天17点开会时携带学生证。请上传汇报稿。')
    expect(r.events).toMatchObject([{ title: '开会', selected: false }])
    expect(r.tasks).toMatchObject([
      { title: '携带学生证', selected: false, timePointTempIds: [] },
      { title: '上传汇报稿', selected: true },
    ])
    expect(r.materials[0]).toMatchObject({ name: '学生证', selected: false })
  })

  it('keeps a final attendance restriction on the linked pair', () => {
    const r = recognize('今天17点开会需带笔记本。仅限入围学生参加。')
    expect(r.events).toMatchObject([{ title: '开会', selected: false }])
    expect(r.tasks).toMatchObject([{ title: '带笔记本', selected: false }])
    for (const action of [...r.events, ...r.tasks]) {
      expect(r.evidence.some(e => action.evidenceIds.includes(e.id) && e.quote === '仅限入围学生参加')).toBe(true)
    }
  })

  it.each([
    ['开会需带笔记本，地点在礼堂', '礼堂'],
    ['开会时请带笔记本，会议地点：报告厅', '报告厅'],
    ['开会，需带笔记本，地点在实验楼', '实验楼'],
  ])('links the venue past a carry instruction in %s', (body, location) => {
    const quote = '今天17点' + body
    const g = recognize(quote + '，明天10点前提交报告。')
    expect(g.events).toMatchObject([{ title: '开会', location, description: quote }])
    expect(g.tasks.map(t => t.title)).toEqual(['带笔记本', '提交报告'])
    expect(g.timePoints.map(t => t.rawText)).toEqual(['今天17点', '明天10点前'])
  })

  it.each(['仅限入围学生参加', '仅限入围团队', '仅限已报名同学出席'])('respects %s on both parts', limit => {
    const g = recognize('今天17点开会需带笔记本，地点在礼堂，' + limit + '。明天12点前提交报告。')
    expect(g.events).toMatchObject([{ selected: false, location: '礼堂' }])
    expect(g.tasks).toMatchObject([{ selected: false }, { title: '提交报告', selected: true }])
    for (const action of [g.events[0], g.tasks[0]]) {
      expect(g.evidence.some(e => e.quote.includes(limit) && action.evidenceIds.includes(e.id))).toBe(true)
    }
  })

  it.each(['开会需带笔记本，地点另行通知', '在南楼开会，请带学生证，地点在礼堂'])('reports unresolved venue in %s', body => {
    const g = recognize('今天17点' + body + '。')
    expect(g.events).toMatchObject([{ location: null }])
    expect(g.ambiguities.map(a => a.field)).toContain('活动地点')
    expect(g.tasks[0].timePointTempIds).toEqual([])
  })

  it.each(['开会，提交报告，地点在礼堂', '开会需带笔记本。地点在礼堂', '开会需带笔记本，明天提交报告，地点在礼堂'])(
    'does not cross unrelated work in %s', body => {
      const g = recognize('今天17点' + body + '。')
      expect(g.events).toMatchObject([{ title: '开会', location: null }])
    },
  )

  it.each(['会议时间待定', '时间另行通知', '时间地点另行通知'])('holds the meeting only for %s', timing => {
    const g = recognize('今天17点开会需带笔记本，' + timing + '。')
    expect(g.events).toMatchObject([{ title: '开会', selected: false }])
    expect(g.tasks).toMatchObject([{ timePointTempIds: [] }])
    expect(g.timePoints).toMatchObject([{ type: 'event_start', normalizedValue: null, selected: false }])
  })

  it('preserves the original punctuation for a separate directive', () => {
    const r = recognize('今天17点开会，请带笔记本。')
    expect(r.events).toMatchObject([{ title: '开会', description: '今天17点开会' }])
    expect(r.tasks).toMatchObject([{ title: '带笔记本', description: '请带笔记本', timePointTempIds: [] }])
    expect(r.materials).toMatchObject([{ name: '笔记本', relatedTaskTempIds: [r.tasks[0].tempId] }])
  })

  it.each([
    '今天17点开会时需携带的报名表。', '今天17点开会时请带笔记本吗？', '上次会议需带笔记本。',
    '今天17点开会材料。', '今天17点开会签到表。', '今天17点上次会议材料。',
    '今天17点开会无需携带材料。', '今天17点开会时请勿带笔记本。', '今天17点不开会请带学生证。',
    '今天17点老师开会时请带学生证。', '今天17点前开会需带笔记本。', '今天17点开会需带笔记本吗？',
  ])('does not invent a meeting or carry task in %s', content => {
    const r = recognize(content)
    expect(r.events).toEqual([])
    expect(r.tasks).toEqual([])
    expect(r.materials).toEqual([])
  })

  it.each([
    ['今天17点开会后提交讲义。', '提交讲义'],
    ['今天17点前提交上次会议材料。', '提交上次会议材料'],
    ['开会时请带学生证。', '带学生证'],
  ])('does not turn a meeting reference into an event in %s', (content, title) => {
    const r = recognize(content)
    expect(r.events).toEqual([])
    expect(r.tasks.map(t => t.title)).toEqual([title])
  })
})
