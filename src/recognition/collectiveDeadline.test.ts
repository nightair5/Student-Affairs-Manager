import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { validateRecognitionQuality } from './qualityValidator'
import { isRecognitionResult } from './schema'
import { tasksOf } from './reviewSelection'

const list = '1．提交报名表。\n2．上传授权书。\n'
const line = '以上材料均须在4月8日17点前提交'
const due = '2026-04-08T17:00:00+08:00'

function read(content: string) {
  const result = buildLocalRecognition({ content, sourceType: 'text', sourceTitle: '校园比赛',
    referenceTime: new Date('2026-03-08T00:00:00.000Z'), timezone: 'Asia/Shanghai', projects: [] })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(e => content.includes(e.quote))).toBe(true)
  const rows = tasksOf(result).map(task => {
    const points = result.timePoints.filter(p => p.relatedTaskTempIds.includes(task.tempId))
    expect(points.map(p => p.tempId)).toEqual(task.timePointTempIds)
    const quotes = result.evidence.filter(e => points[0]?.evidenceIds.includes(e.id)).map(e => e.quote)
    return { task, points, date: points[0]?.normalizedValue, quotes }
  })
  return { rows, result }
}

describe('collective deadline after a delivery list', () => {
  it.each(['以上材料均须在4月8日17点前提交到课程系统', '以上材料均须在4月8日17点前提交，提交渠道：课程系统', '请于4月8日17点前统一提交上述材料，提交平台：课程系统'])(
    'keeps one shared channel and the separate ownership of all deliveries in %s', text => {
      const { rows, result } = read(list + text + '。')
      expect(rows.map(r => [r.task.title, r.date])).toEqual([['提交报名表', due], ['上传授权书', due]])
      expect(result.materials.map(m => [m.name, m.submissionChannel])).toEqual([['报名表', '课程系统'], ['授权书', '课程系统']])
      for (const m of result.materials) {
        expect(result.evidence.filter(e => m.evidenceIds.includes(e.id)).map(e => e.quote)).toContain(text)
      }
    },
  )
  it('does not silently replace an existing channel with the collective one', () => {
    const { rows, result } = read('1、提交报名表，提交渠道：社团平台。\n2、上传授权书。\n' + line + '，提交渠道：课程系统。')
    expect(rows.map(r => r.date)).toEqual([due, due])
    expect(result.materials.map(m => [m.name, m.submissionChannel])).toEqual([['报名表', null], ['授权书', '课程系统']])
    expect(result.ambiguities.some(a => a.field === '提交渠道')).toBe(true)
  })
  it('retains both competing collective deadlines as unresolved', () => {
    const { rows, result } = read(list + line + '。\n以上材料均须在4月12日17点前提交。')
    expect(rows.filter(r => r.task.selected).map(r => r.task.title)).toEqual(['提交报名表', '上传授权书'])
    expect(result.timePoints.some(p => p.selected)).toBe(false)
    expect(result.timePoints.map(p => p.rawText)).toEqual(['4月8日17点前', '4月12日17点前'])
  })
  it('keeps the two submissions and the next event without creating an umbrella task', () => {
    const source = '第一阶段：\n' + list + line + '。\n第二阶段：\n4月12日14点参加答辩。'
    const { rows, result } = read(source)
    expect(rows.map(r => [r.task.title, r.task.selected, r.date])).toEqual([
      ['提交报名表', true, due], ['上传授权书', true, due],
    ])
    expect(result.milestones.map(m => m.title)).toEqual(['第一阶段'])
    expect(result.materials.some(m => m.name === '以上材料')).toBe(false)
    expect(rows[0].quotes).toEqual(expect.arrayContaining(['1．提交报名表', '第一阶段', line]))
    expect(rows[1].quotes).toEqual(expect.arrayContaining(['2．上传授权书', '第一阶段', line]))
    expect(rows[0].points[0].tempId).not.toBe(rows[1].points[0].tempId)
    expect(result.events).toMatchObject([{ title: '参加答辩' }])
    const event = result.events[0]
    expect(result.timePoints.find(p => p.tempId === event.startTimePointTempId)?.normalizedValue).toBe('2026-04-12T14:00:00+08:00')
    expect(result.evidence.filter(e => event.evidenceIds.includes(e.id)).map(e => e.quote)).toContain('第二阶段')
    expect(validateRecognitionQuality(result, source).issues).toEqual([])
  })

  it.each([
    ['1.', '2.', '\n', '上述文件请于4月8日17点前提交'],
    ['1、', '2、', '。\r\n', '以上材料  均须在 4月8日17点 前提交'],
    ['（一）', '（二）', '；\n', '以上材料截止时间为4月8日17点'],
    ['一、', '二、', '\n', '请于4月8日17点前提交以上材料'],
    ['• ', '• ', '\r\n', '上述材料统一于4月8日17点之前提交'],
  ])('follows marked lists and retains the complete citation for %s', (a, b, nl, deadline) => {
    const { rows } = read([a + '提交报名表', b + '上传授权书', deadline].join(nl))
    expect(rows.map(r => r.date)).toEqual([due, due])
    for (const row of rows) expect(row.quotes).toContain(deadline)
  })

  it('retains the specific date and the eligibility of each item', () => {
    const { rows } = read('1、4月6日前提交报名表。\n2、已报名的同学请上传授权书。\n' + line)
    expect(rows.map(r => [r.date, r.task.selected])).toEqual([['2026-04-06', true], [due, false]])
    expect(rows[0].quotes).not.toContain(line)
    expect(rows[1].quotes).toContain(line)
  })
  it('keeps a restricted stage unselected', () => {
    const { rows } = read('第一阶段（仅限入围者）：\n' + list + line)
    expect(rows.map(r => [r.date, r.task.selected])).toEqual([[due, false], [due, false]])
  })
  it('retains uncertainty without inventing a month', () => {
    const { rows } = read(list + '以上材料均须在8号17点前提交。')
    expect(rows).toHaveLength(2)
    for (const row of rows) expect(row.points).toMatchObject([{ normalizedValue: null, needsConfirmation: true, selected: false }])
  })
  it('stops at a new numbered sequence', () => {
    const { rows } = read('1．提交海报。\n2．上传简历。\n' + list + line)
    expect(rows.map(r => r.date)).toEqual([undefined, undefined, due, due])
  })
  it.each(['\n', '复赛：\n', '其他事项：\n', '另有说明。\n', '3．参加答辩。\n'])(
    'does not cross the intervening row %j', separator => {
      const { rows } = read(list + separator + line)
      expect(rows.slice(0, 2).map(r => r.date)).toEqual([undefined, undefined])
    },
  )
  it.each(['截止日期：4月8日17点', '请于4月8日17点前提交。', '请于4月8日17点前提交简历。',
    '如入围，' + line, '以上材料无需在4月8日17点前提交。', '以上材料暂定于4月8日17点前提交。',
    '以上材料均须在4月8日17点或4月12日17点前提交。', line + '吗？', line + '。\n截止时间另行通知。'])(
    'does not spread an unrelated, qualified or uncertain instruction %s', text => {
      const { rows } = read(list + text)
      expect(rows.slice(0, 2).map(r => r.date)).toEqual([undefined, undefined])
    },
  )
  it.each(['以上材料暂定于4月8日17点前提交。', line + '吗？',
    '以上材料均须在4月8日17点或4月12日17点前提交。', line + '。\n截止时间另行通知。'])(
    'does not default to a precise aggregate deadline when the statement is unsettled: %s', text => {
      const { rows, result } = read(list + text)
      expect(rows.filter(r => r.task.selected).map(r => r.task.title)).toEqual(['提交报名表', '上传授权书'])
      expect(result.timePoints.some(p => p.selected && p.normalizedValue)).toBe(false)
    },
  )
  it('does not silently select a collective reference after a stage boundary', () => {
    const { rows } = read('第一阶段：\n' + list + '第二阶段：\n' + line)
    expect(rows.filter(r => r.task.selected).map(r => r.task.title)).toEqual(['提交报名表', '上传授权书'])
  })
  it('keeps a confirmed delivery when the preceding text is just a catalogue', () => {
    const { rows } = read('所需材料：申请表、在读证明。\n' + line)
    expect(rows.map(r => [r.task.selected, r.date])).toEqual([[true, due]])
  })
  it('retains the conflicting statement for review when all entries have different local dates', () => {
    const { rows } = read('1、4月6日前提交报名表。\n2、4月7日前上传授权书。\n' + line)
    expect(rows.map(r => [r.date, r.task.selected])).toEqual([
      ['2026-04-06', true], ['2026-04-07', true], [due, false],
    ])
    expect(rows[2].quotes).toContain(line)
  })
  it('keeps a separate delivery requirement for a list of preparation steps', () => {
    const { rows } = read('1、填写申请表。\n2、打印授权书。\n' + line)
    expect(rows.slice(0, 2).map(r => r.date)).toEqual([undefined, undefined])
    expect(rows.some(r => r.task.actionVerb === '提交' && r.date === due)).toBe(true)
  })
})
