import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function recognizeMeeting(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai', projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  for (const ref of result.evidence) expect(content).toContain(ref.quote)
  return { ...result, tasks: tasksOf(result).map(t => t.title) }
}

describe('a meeting predicate is distinct from a reference to a meeting', () => {
  it.each([
    ['开会', '开会', null],
    ['开个会', '开会', null],
    ['来开个会', '开会', null],
    ['开一次会', '开会', null],
    ['开个小会讨论一下', '开会', null],
    ['开个班会', '班会', null],
    ['开一次班会', '班会', null],
    ['在礼堂开安全例会', '安全例会', '礼堂'],
    ['在会议室开学习交流会', '学习交流会', '会议室'],
    ['在南楼301开个会', '开会', '南楼301'],
    ['在南楼开线上会议', '线上会议', '南楼'],
    ['开个线上会议', '线上会议', null],
    ['线上开会', '线上开会', null],
    ['开班会', '班会', null],
    ['召开会议', '会议', null],
    ['在南楼开会', '开会', '南楼'],
    ['在礼堂开会', '开会', '礼堂'],
    ['在会议室开会', '开会', '会议室'],
    ['会议室A开会', '开会', '会议室A'],
    ['在线上开会', '线上开会', null],
    ['请到南楼301开会', '开会', '南楼301'],
    ['在A101开会', '开会', 'A101'],
    ['在礼堂开班会', '班会', '礼堂'],
    ['开题答辩', '开题答辩', null],
    ['开题交流会', '开题交流会', null],
    ['开学交流会', '开学交流会', null],
    ['开幕式说明会', '开幕式说明会', null],
    ['开放日交流会', '开放日交流会', null],
    ['在汇报厅开个会', '开会', '汇报厅'],
    ['在会议室开会讨论期末计划', '开会', '会议室'],
    ['在南楼开题答辩', '开题答辩', '南楼'],
    ['在礼堂召开开题说明会', '开题说明会', '礼堂'],
    ['开放日讲座', '开放日讲座', null],
  ] as const)('preserves the place and the whole event name in %s', (body, title, location) => {
    const quote = '今天17点' + body
    const g = recognizeMeeting(quote + '。')
    expect(g.tasks).toEqual([])
    expect(g.events).toMatchObject([{ title, description: quote, location, selected: true }])
    expect(g.timePoints).toMatchObject([{
      tempId: g.events[0].startTimePointTempId, type: 'event_start', rawText: '今天17点',
      normalizedValue: '2026-03-08T17:00:00+08:00', selected: true,
    }])
  })

  it('keeps an ambiguous weekday pending with a real event to review', () => {
    const g = recognizeMeeting('周五17点开会。')
    expect(g.events).toMatchObject([{ title: '开会', selected: false }])
    expect(g.timePoints).toMatchObject([{ rawText: '周五17点', normalizedValue: null, needsConfirmation: true, selected: false }])
  })

  it('does not silently choose between two venues', () => {
    const g = recognizeMeeting('今天17点在南楼开会，地点为北楼。')
    expect(g.events).toMatchObject([{ title: '开会', location: null }])
    expect(g.ambiguities.some(a => a.field === '活动地点')).toBe(true)
  })

  it('preserves alternative campus locations for review', () => {
    const g = recognizeMeeting('今天17点在会议室或礼堂开会。')
    expect(g.events).toMatchObject([{ title: '开会', location: null }])
    expect(g.ambiguities.some(a => a.field === '活动地点')).toBe(true)
  })

  it('keeps event endpoints separate from the task deadline', () => {
    const g = recognizeMeeting('今天17点至18点在礼堂开会，明天10点前提交报告。')
    expect(g.events).toMatchObject([{ title: '开会', location: '礼堂', selected: true }])
    expect(g.tasks).toEqual(['提交报告'])
    expect(g.timePoints.map(p => [p.type, p.rawText])).toEqual([
      ['event_start', '今天17点'], ['event_end', '18点'], ['submission_deadline', '明天10点前'],
    ])
  })

  it.each([
    '今天17点本来就没安排开会。', '今天17点本来就没安排会议。', '今天17点没有安排班会。',
    '今天17点不安排会议。', '今天17点没有会议。', '今天17点不召开会议。', '今天17点无班会。',
    '今天17点不开个会。', '今天17点没安排在礼堂开会。', '今天17点没有安排开个小会。',
    '今天17点不开会。', '今天17点不再开会。', '今天17点不开班会。', '今天17点不在南楼开会。',
    '今天17点不线上开会。', '今天17点开会取消。', '今天17点不用开会。', '今天17点开会仅供参考。',
    '今天17点开会材料。', '今天17点开会通知。', '今天17点开会纪要。', '开会。',
    '今天17点开会照片。', '今天17点开会用的幻灯片。', '今天17点开会签到表。', '今天17点开会议程。',
    '今天17点开会吗？', '今天17点不能开会。', '今天17点不准备开会。', '今天17点无法开会。',
    '今天17点开会已结束。', '今天17点开会前。', '今天17点不开线上会议。', '今天17点前开会。',
  ])('does not create an appointment or task for %s', content => {
    const g = recognizeMeeting(content)
    expect(g.events).toEqual([])
    expect(g.tasks).toEqual([])
  })

  it.each([
    ['前确认是否参加会议', '确认是否参加会议'],
    ['前提交会议安排', '提交会议安排'],
    ['前提交开会照片', '提交开会照片'],
    ['开会前打印讲义', '打印讲义'],
    ['开会前准备材料', '准备材料'],
    ['开会前签到', '完成签到'],
    ['前提交开会材料', '提交开会材料'],
    ['前下载开会通知', '下载开会通知'],
    ['前上传开题报告', '上传开题报告'],
    ['前确认是否开会', '确认是否开会'],
  ])('keeps the task as the sole action in %s', (body, title) => {
    const g = recognizeMeeting('今天17点' + body + '。')
    expect(g.tasks).toEqual([title])
    expect(g.events).toEqual([])
    expect(g.timePoints.some(p => p.type === 'event_start')).toBe(false)
  })
})
