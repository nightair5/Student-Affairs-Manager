import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function read(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知', timezone: 'Asia/Shanghai',
    referenceTime: new Date('2026-03-08T00:00:00.000Z'), projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(ref => content.includes(ref.quote))).toBe(true)
  const tasks = tasksOf(result)
  const rows = tasks.map(task => {
    const points = result.timePoints.filter(point => point.relatedTaskTempIds.includes(task.tempId))
    expect(points.map(point => point.tempId)).toEqual(task.timePointTempIds)
    const evidence = result.evidence.filter(ref => points[0]?.evidenceIds.includes(ref.id))
    const stage = result.milestones.find(entry => entry.tasks.includes(task))?.title
    return { title: task.title, selected: task.selected, stage, points,
      date: points[0]?.normalizedValue, quotes: evidence.map(ref => ref.quote) }
  })
  return { rows, ...result }
}

const first = '2026-04-08T17:00:00+08:00'
const second = '2026-04-12T18:00:00+08:00'

describe('independent deadline fields', () => {
  it.each(['\n', '\r\n', '。\n', '。\r\n'])('links each hand-in to its own following field with %j', nl => {
    const r = read(['请提交报名表', '截止日期为4月8日17点', '请上传论文', '截止日期为4月12日18点'].join(nl))
    expect(r.rows.map(row => [row.title, row.date])).toEqual([['提交报名表', first], ['上传论文', second]])
    expect(r.rows[0].quotes).toContain('截止日期为4月8日17点')
    expect(r.rows[1].quotes).toContain('截止日期为4月12日18点')
    expect(r.rows[1].quotes.join('')).not.toContain('报名表')
  })

  it('distinguishes identically named entries under distinct stage headings', () => {
    const r = read('初赛：\n提交报名表\n截止时间：4月8日17点\n复赛：\n提交报名表\n截止时间：4月12日18点')
    expect(r.rows.map(row => [row.stage, row.title, row.selected, row.date])).toEqual([
      ['初赛', '提交报名表', true, first], ['复赛', '提交报名表', true, second],
    ])
  })

  it.each(['截止时间：', '提交截止时间：', '截止日期为', '截止：', '截止时间: '])(
    'applies %s to the immediately preceding item, even within numbered entries', label => {
      const r = read('1、提交报名表\n' + label + '4月8日17点\n2、上传授权书\n' + label + '4月12日18点')
      expect(r.rows.map(row => row.date)).toEqual([first, second])
    },
  )
  it.each(['截止时间：4月8日17点', '4月8日17点前：', '4月8日17点截止：'])(
    'binds each list once, without borrowing another item as evidence for %s', label => {
      const r = read('初赛：\n' + label + '\n1.提交报名表\n2.上传介绍视频\n复赛：\n截止时间：4月12日18点\n1.提交报名表\n2.上传展示视频')
      expect(r.rows.map(row => [row.stage, row.title, row.date])).toEqual([
        ['初赛', '提交报名表', first], ['初赛', '上传介绍视频', first],
        ['复赛', '提交报名表', second], ['复赛', '上传展示视频', second],
      ])
      expect(r.rows[1].quotes).toContain(label)
      expect(r.rows[1].quotes.join('')).not.toContain('报名表')
      expect(r.rows.every(row => row.points.length === 1 && row.points[0].type === 'submission_deadline')).toBe(true)
    },
  )
  it('keeps individual exceptions and ends the list at a paragraph break', () => {
    const r = read('截止时间：4月8日17点\n1、提交报名表\n2、4月12日18点前上传授权书\n\n3、提交介绍信')
    expect(r.rows.map(row => row.date)).toEqual([first, second, undefined])
  })
  it('keeps relative deadlines and date-only precision in the reference timezone', () => {
    const r = read('提交草稿\n截止时间：明天下午五点前\n上传终稿\n截止日期：4月12日')
    expect(r.rows.map(row => row.date)).toEqual(['2026-03-09T17:00:00+08:00', '2026-04-12'])
    expect(r.rows[1].points[0].isAllDay).toBe(true)
  })
  it('never promotes an unknown month to a real deadline', () => {
    const r = read('提交申请表\n截止时间：14号17点')
    expect(r.rows[0].points).toMatchObject([{ normalizedValue: null, needsConfirmation: true, selected: false }])
  })
  it('respects optional participation even when the deadline is explicit', () => {
    const r = read('入围团队请提交海报\n截止时间：4月8日17点')
    expect(r.rows).toMatchObject([{ selected: false, date: first }])
  })
  it.each(['\n\n', '\n复赛：\n', '\n其他事项：\n', '\n以下安排待定。\n', '\n指导老师负责审核。\n'])(
    'does not jump over a boundary %j', gap => {
      const r = read('提交申请表' + gap + '截止时间：4月8日17点')
      expect(r.rows[0].points).toEqual([])
    },
  )
  it('never overwrites a deadline or attaches a field to a meeting', () => {
    const r = read('请于4月8日17点前提交报告\n截止时间：4月12日18点\n请参加答辩\n截止时间：4月16日12点')
    expect(r.rows.map(row => row.date)).toEqual([first])
    expect(r.events).toMatchObject([{ startTimePointTempId: null }])
  })
  it.each(['截止时间：4月8日17点或4月12日18点', '截止时间：4月8日17点？', '公示时间：4月8日17点',
    '截止时间：4月8日17点\n截止时间：4月12日18点', '截止时间已取消，原定4月8日17点'])(
    'rejects non-binding fields and mutually exclusive dates in %s', label => {
      const r = read('提交申请表\n' + label)
      expect(r.rows[0].points.some(point => point.selected && point.normalizedValue)).toBe(false)
    },
  )
  it('preserves separate clocks and owners across an event and non-list text', () => {
    const r = read('4月8日17点前：\n1、提交报名表\n2、参加面试\n正文另有通知。\n3、上传授权书')
    expect(r.rows.map(row => row.date)).toEqual([first, undefined])
    expect(r.events[0].startTimePointTempId).toBeNull()
  })
  it('resets the field when the next numbered list starts without a blank line', () => {
    const r = read('截止日期：4月8日17点\n1、请提交报名表\n2、请上传授权书\n截止日期：4月12日18点\n1、请提交演示稿\n2、请上传海报')
    expect(r.rows.map(row => row.date)).toEqual([first, first, second, second])
  })
  it('does not impose a preceding deadline on a different explicit round', () => {
    const r = read('截止时间：4月8日17点\n1、初赛：提交报名表\n2、复赛：上传作品')
    expect(r.rows.map(row => row.date)).toEqual([first, undefined])
  })
  it('does not silently assign a single trailing field to just the last independent list item', () => {
    const r = read('1、提交报名表\n2、上传作品\n截止日期：4月8日17点')
    expect(r.rows.map(row => row.date)).toEqual([undefined, undefined])
  })
  it.each(['变更：截止时间待定。', '截止时间另行通知。', '更正：取消原截止日期。'])(
    'does not revive a standalone deadline followed by %s', correction => {
      const r = read('提交申请表\n截止时间：4月8日17点\n' + correction)
      expect(r.rows[0].points.some(point => point.selected && point.normalizedValue)).toBe(false)
    },
  )
  it('does not borrow a date when another line supplies an independent instruction', () => {
    const r = read('请于4月8日17点提交申请表\n截止时间：4月12日18点\n1、上传海报\n2、上传介绍视频')
    expect(r.rows.map(row => row.date)).toEqual([first, second, second])
  })
})
