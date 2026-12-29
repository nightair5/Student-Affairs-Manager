import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function read(content: string) {
  const result = buildLocalRecognition({ content, sourceType: 'text', sourceTitle: '匿名比赛通知', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai' })
  expect(isRecognitionResult(result)).toBe(true)
  for (const e of result.evidence) expect(content).toContain(e.quote)
  const rows = tasksOf(result).map(t => {
    const p = result.timePoints.find(point => t.timePointTempIds.includes(point.tempId))
    return { title: t.title, selected: t.selected, value: p?.normalizedValue, point: p,
      quotes: result.evidence.filter(e => p?.evidenceIds.includes(e.id)).map(e => e.quote) }
  })
  return { ...result, rows }
}

const due = '2026-04-08T17:00:00+08:00'

describe('括号中注明的阶段截止', () => {
  it.each([
    ['一、报名阶段（4月8日17点截止）', '报名阶段'],
    ['二、作品提交阶段（4月8日17点截止）', '作品提交阶段'],
    ['【初赛】（截止时间：4月8日17点）', '初赛'],
    ['【复赛（截止时间：4月8日17点）】', '复赛'],
    ['初赛（4月8日17点截止）：', '初赛'],
    ['初赛（4月8日17点截止）', '初赛'],
    ['第一阶段（截止时间为4月8日17点）', '第一阶段'],
    ['(二) 复赛阶段 (4 月 8 日 17 点截止)', '复赛阶段'],
    ['复审环节（截止日期：4月8日17:00）', '复审环节'],
    ['第一阶段（选题）（4月8日17点截止）', '第一阶段（选题）'],
  ])('保留阶段名、清单和原句 %s', (header, name) => {
    const r = read(header + '\r\n1. 提交报名表。\r\n2. 上传介绍视频。')
    expect(r.rows.map(t => [t.title, t.value])).toEqual([['提交报名表', due], ['上传介绍视频', due]])
    expect(r.milestones.map(m => m.title)).toEqual([name])
    for (const t of r.rows) expect(t.quotes).toContain(header)
    expect(r.rows[0].point?.tempId).not.toBe(r.rows[1].point?.tempId)
  })
  it('不会复用到下一阶段的同名材料', () => {
    const r = read('第一阶段（截止时间为4月8日17点）\n请提交论文。\n第二阶段（4月15日17点截止）\n请提交论文。')
    expect(r.milestones.map(m => m.title)).toEqual(['第一阶段', '第二阶段'])
    expect(r.rows.map(t => [t.title, t.selected, t.value])).toEqual([['提交论文', true, due], ['提交论文', true, '2026-04-15T17:00:00+08:00']])
  })
  it('保留阶段受众，不自动认定学生入围', () => {
    const r = read('复赛（仅限入围团队）（截止时间：4月8日17点）\n提交海报。')
    expect(r.rows).toMatchObject([{ title: '提交海报', selected: false, value: due }])
    expect(r.ambiguities.some(a => a.field === '适用对象')).toBe(true)
  })
  it('个人提前交件和活动时间不修改', () => {
    const r = read('初赛阶段（截止时间：4月8日17点）\n4月7日18点前上传海报。\n提交报名表。\n4月9日14点参加面试。')
    expect(r.rows.map(t => t.value)).toEqual(['2026-04-07T18:00:00+08:00', due])
    expect(r.rows[0].quotes).not.toContain('初赛阶段（截止时间：4月8日17点）')
    expect(r.events).toHaveLength(1)
    expect(r.timePoints.find(p => p.tempId === r.events[0].startTimePointTempId)?.normalizedValue).toBe('2026-04-09T14:00:00+08:00')
  })
  it.each(['\n\n', '\n其他事项：', '\n复赛：\n'])('范围不能越过 %j', sep => {
    const r = read('初赛阶段（截止时间：4月8日17点）\n提交报名表。' + sep + '请上传论文。')
    expect(r.rows.find(t => t.title === '提交报名表')?.value).toBe(due)
    expect(r.rows.find(t => t.title === '上传论文')?.value).toBeUndefined()
  })
  it.each(['暂定4月8日17点截止', '8日17点截止', '4月31日17点截止', '截止时间另行通知'])('保留不确定的截止 %s', detail => {
    const r = read('一、报名阶段（' + detail + '）\n请提交报名表。')
    expect(r.rows).toMatchObject([{ title: '提交报名表', point: { normalizedValue: null, selected: false, needsConfirmation: true } }])
  })
  it('保留任务后的独立更正或暂缓说明', () => {
    const r = read('初赛（4月8日17点截止）\n提交报名表。\n截止时间另行通知。')
    expect(r.rows).toMatchObject([{ title: '提交报名表', value: null }])
  })
  it('截止时间在字段内部标作暂定时也要核对', () => {
    const r = read('一、报名阶段（截止时间暂定4月8日17点）\n请提交报名表。')
    expect(r.rows).toMatchObject([{ title: '提交报名表', point: { normalizedValue: null, selected: false, needsConfirmation: true } }])
  })
  it.each(['本阶段截止时间另行通知', '截止时间另行通知', '本阶段截止日期待定'])('后续声明 %s 应结束原截止的自动分配', line => {
    const r = read('复赛阶段（截止时间：4月8日17点）\n1. 提交报名表。\n2. 提交海报。\n' + line + '。')
    expect(r.rows).toHaveLength(2)
    for (const t of r.rows) {
      expect(t.point).toMatchObject({ normalizedValue: null, selected: false, needsConfirmation: true })
      expect(t.quotes).toContain(line)
    }
  })
  it('阶段延期只更新继承了该时间的交付', () => {
    const line = '截止日期延长至4月10日17点'
    const r = read('一、报名阶段（4月8日17点截止）\n1. 4月7日18点前提交报名表。\n2. 提交海报。\n3. 上传申请表。\n' + line + '。')
    expect(r.rows.map(t => [t.title, t.value])).toEqual([['提交报名表', '2026-04-07T18:00:00+08:00'],
      ['提交海报', '2026-04-10T17:00:00+08:00'], ['上传申请表', '2026-04-10T17:00:00+08:00']])
    expect(r.rows[1].quotes).toContain(line)
    expect(r.rows[2].quotes).toContain(line)
  })
  it('下一个活动阶段不重复建活动，也不能沿用前一阶段的名字', () => {
    const head = '二、答辩阶段（4月12日14点）'
    const r = read('一、报名阶段（4月8日17点截止）\n1. 提交报名表。\n2. 提交海报。\n' + head + '\n请参加答辩。')
    expect(r.rows.map(t => t.value)).toEqual([due, due])
    expect(r.events).toMatchObject([{ title: '参加答辩', selected: true }])
    const time = r.timePoints.find(p => p.tempId === r.events[0].startTimePointTempId)
    expect(time?.normalizedValue).toBe('2026-04-12T14:00:00+08:00')
    expect(r.evidence.filter(e => time?.evidenceIds.includes(e.id)).map(e => e.quote)).toEqual(expect.arrayContaining([head, '答辩阶段']))
  })
  it.each(['答辩环节', '面试阶段', '初赛阶段', '培训环节'])('日程标题和参加对象同名时只建一场 %s', stage => {
    const title = '参加' + stage.slice(0, -2)
    const r = read(stage + '（4月12日14点）\n请' + title + '。')
    expect(r.rows).toHaveLength(0)
    expect(r.events).toMatchObject([{ title, selected: true }])
    expect(r.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-12T14:00:00+08:00'])
  })
  it('日程标题中的时间不转给同阶段交件', () => {
    const r = read('答辩阶段（4月12日14点）\n请参加答辩。\n上传海报。')
    expect(r.rows).toMatchObject([{ title: '上传海报', value: undefined }])
    expect(r.events.map(e => e.title)).toEqual(['参加答辩'])
  })
  it('仅报名本身有日期时不删除独立报名事项', () => {
    const r = read('报名（4月8日截止）\n4月9日参加答辩。')
    expect(r.rows).toMatchObject([{ title: '报名', value: '2026-04-08' }])
    expect(r.events).toHaveLength(1)
  })
})
