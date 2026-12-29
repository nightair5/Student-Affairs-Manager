import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { reviewAudience } from './reviewAudience'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function parse(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai', projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(ref => content.includes(ref.quote))).toBe(true)
  return result
}

describe('event names and locations before the action is normalized', () => {
  it.each(['答辩', '入围答辩', '培训', '摄影工作坊', '学生会议', '讲座', '入围陈述'])(
    'keeps %s in a heading followed by time and venue alone', title => {
      const quote = title + '安排：4月18日14点在礼堂举行'
      const r = parse(quote + '。')
      expect(tasksOf(r)).toEqual([])
      const restricted = title.startsWith('入围')
      expect(r.events).toMatchObject([{ title, description: quote, location: '礼堂', selected: !restricted }])
      expect(r.timePoints).toMatchObject([{ type: 'event_start', normalizedValue: '2026-04-18T14:00:00+08:00' }])
      if (restricted) expect(reviewAudience(r, r.events[0].evidenceIds)).toContain(title)
    },
  )
  it.each([
    ['培训安排：4月18日14点。', '培训', null],
    ['培训安排: 4月18日14点在报告厅召开。', '培训', '报告厅'],
    ['培训安排：4月18日14点至16点在南楼301举行。', '培训', '南楼301'],
    ['4月18日14点在礼堂举行入围答辩。', '入围答辩', '礼堂'],
    ['请于4月18日14点在礼堂参加面试。', '参加面试', '礼堂'],
    ['4月18日14点到甲楼201出席报告会。', '出席报告会', '甲楼201'],
    ['4月18日14点举行答辩。', '答辩', null],
    ['答辩将在4月18日14点举行。', '答辩', null],
    ['面试定于4月18日14点，地点为礼堂。', '面试', '礼堂'],
    ['入围陈述定于4月18日14点，地点：甲楼 201。', '入围陈述', '甲楼 201'],
    ['交流会定于4月18日14点，地点在报告厅。', '交流会', '报告厅'],
    ['交流会定于4月18日14点在礼堂举行，地点为礼堂。', '交流会', '礼堂'],
  ])('binds only the actual venue in %s', (source, title, location) => {
    const r = parse(source)
    expect(r.events).toMatchObject([{ title, location }])
    const event = r.events[0]
    expect(r.evidence.filter(ref => event.evidenceIds.includes(ref.id))
      .some(ref => ref.quote.includes(source.slice(0, -1)))).toBe(true)
    if (source.includes('至16点')) expect(r.timePoints.map(t => [t.type, t.normalizedValue])).toEqual([
      ['event_start', '2026-04-18T14:00:00+08:00'], ['event_end', '2026-04-18T16:00:00+08:00'],
    ])
  })
  it.each(['4月18日14点前提交报告', '请于4月18日14点前上传简历', '4月18日14点提交培训材料'])(
    'prioritizes the independent task after a heading in %s', body => {
      const r = parse('培训安排：' + body + '。')
      expect(r.events).toEqual([])
      expect(tasksOf(r)).toHaveLength(1)
      expect(r.timePoints[0].type).toBe('submission_deadline')
    },
  )
  it('keeps the explicit event in the body of the schedule', () => {
    expect(parse('培训安排：4月18日14点参加说明会。').events).toMatchObject([{ title: '参加说明会' }])
  })
  it.each(['培训安排：在礼堂举行。', '安排：4月18日14点在礼堂举行。', '面试安排：4月18日14点公布名单。',
    '面试安排：4月18日14点取消。', '培训安排：4月18日14点前在礼堂领取材料。'])(
    'does not invent an event for %s', source => {
      expect(parse(source).events).toEqual([])
    },
  )
  it.each(['乙楼', '乙楼201'])('does not silently choose between 礼堂 and %s', place => {
    const r = parse('面试定于4月18日14点在礼堂举行，地点为' + place + '。')
    expect(r.events).toMatchObject([{ location: null }])
    expect(r.ambiguities.some(note => note.field === '活动地点' && note.message.includes('核对'))).toBe(true)
  })
  it.each(['地点待定', '地点暂定为礼堂', '地点为甲楼或乙楼', '地点另行通知', '地点为礼堂请提交报告'])(
    'does not accept an unconfirmed or compound venue in %s', note => {
      const r = parse('面试定于4月18日14点，' + note + '。')
      expect(r.events[0].location).toBe(null)
    },
  )
  it('does not transfer a venue to a different event across sentences', () => {
    const r = parse('面试定于4月18日14点，地点为学术报告厅。培训安排：4月19日15点在甲楼举行。')
    expect(r.events.map(e => [e.title, e.location])).toEqual([['面试', '学术报告厅'], ['培训', '甲楼']])
    expect(r.events[0].description).not.toContain('甲楼')
    expect(r.events[1].description).not.toContain('报告厅')
  })
  it.each(['面试定于4月18日14点在甲楼或乙楼举行。', '培训安排：4月18日14点在甲楼或乙楼举行。',
    '交流会定于4月18日14点，地点为礼堂或报告厅。', '交流会定于4月18日14点，地点为甲楼和乙楼。'])(
    'preserves the clock and asks about alternative places in %s', source => {
      const r = parse(source)
      expect(r.events).toMatchObject([{ location: null }])
      expect(r.timePoints[0].normalizedValue).toBe('2026-04-18T14:00:00+08:00')
      expect(r.ambiguities.some(note => note.field === '活动地点' && note.message.includes('核对'))).toBe(true)
    },
  )
  it.each([
    ['答辩将在4月18日14点在礼堂举行。', '答辩', '礼堂'],
    ['请于4月18日14点参加在礼堂举行的面试。', '参加面试', '礼堂'],
    ['交流会定于4月18日14点，地点为和平楼。', '交流会', '和平楼'],
  ])('separates the venue from title and date introducers in %s', (source, title, location) => {
    expect(parse(source).events).toMatchObject([{ title, location }])
  })
})
