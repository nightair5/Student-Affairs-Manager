import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewFacts'

function parse(content: string) {
  return buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知', timezone: 'Asia/Shanghai',
    referenceTime: new Date('2026-03-08T00:00:00Z'), projects: [], tasks: [],
  })
}

describe('交件疑问与核实指令', () => {
  it.each([
    '请问是否需要于4月7日前提交报名表？', '是否需要提交报名表？', '需不需要填写报名表？',
    '需要填写报名表吗？', '需要于4月7日前上传成绩单吗？', '要不要上传成绩单',
    '必须提交报名表吗？', '请问报名表是否需要提交？', '能不能在4月7日前交申请表',
    '报名表还要交吗？', '不需要提交报名表吗？', '请问报名表怎么提交？', '可以提交报告吗?',
    '成绩单是不是要上交', '能否上传答辩材料？', '是否应递交申请书', '请问这份申请书要交几份？', '调查问卷是否需要提交？',
  ])('保留问句的原文，不生成确定的交件或日期 %s', content => {
    const r = parse(content)
    expect(tasksOf(r)).toEqual([])
    expect(r.events).toEqual([])
    expect(r.materials).toEqual([])
    expect(r.timePoints).toEqual([])
    const note = r.ambiguities.find(a => a.field === '提交要求')
    expect(note?.message).toContain('询问')
    expect(r.evidence.some(e => note?.evidenceIds.includes(e.id) && e.quote === content)).toBe(true)
  })

  it.each(['请问是否需要在4月7日前上传成绩单？', '成绩单是否需要上传？', '需要另交成绩单吗？'])('独立询问不增删或改期 %s', query => {
    const r = parse('请于4月2日前交报告，' + query)
    expect(tasksOf(r)).toMatchObject([{ title: '交报告', selected: true }])
    expect(r.materials).toMatchObject([{ name: '报告', selected: true }])
    expect(r.timePoints).toMatchObject([{ normalizedValue: '2026-04-02', selected: true }])
    const note = r.ambiguities.find(a => a.field === '提交要求')
    expect(r.evidence.some(e => note?.evidenceIds.includes(e.id) && e.quote === query)).toBe(true)
  })

  it('询问中的日期不能传给下一项独立交件', () => {
    const r = parse('是否需要在4月7日前交报告？请于4月22日12点前上传成绩单。')
    expect(tasksOf(r)).toMatchObject([{ title: '上传成绩单', selected: true }])
    expect(r.materials.map(m => m.name)).toEqual(['成绩单'])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-22T12:00:00+08:00'])
  })

  it.each(['核对是否已提交报名表', '确认是否需要提交报名表', '回复能否上传成绩单', '核对是否要上交成绩单'])('保留要求学生去做的核实动作 %s', request => {
    const r = parse('请于4月7日前' + request + '。')
    expect(tasksOf(r)).toMatchObject([{ title: request, selected: true }])
    expect(r.timePoints).toMatchObject([{ normalizedValue: '2026-04-07', selected: true }])
    expect(r.materials).toEqual([])
    expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(false)
  })

  it.each([
    '核实是否已于4月7日前提交申请表', '核对是否已于4月7日前提交申请表', '核对能否在4月7日前上传成绩单',
    '确认是否已在4月7日前填写报名表', '回复是否需要4月7日前交申请书', '核实是否已填写调查问卷',
  ])('把所问日期留在问题里 %s', request => {
    for (const prefix of ['请', '请于4月12日14点前']) {
      const quote = prefix + request
      const r = parse(quote + '。')
      expect(tasksOf(r)).toMatchObject([{ title: request, selected: true, description: quote }])
      expect(r.timePoints.map(t => t.normalizedValue)).toEqual(prefix === '请' ? [] : ['2026-04-12T14:00:00+08:00'])
      expect(r.materials).toEqual([])
      expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(false)
    }
  })

  it.each([
    ['同学们需要于4月7日前提交报名表。', '提交报名表', '报名表'],
    ['请填写是否参加问卷。', '填写是否参加问卷', '是否参加问卷'],
    ['请上交是否参加活动的确认表。', '上交是否参加活动的确认表', '是否参加活动的确认表'],
    ['请于4月7日前提交确认表。', '提交确认表', '确认表'],
  ])('保留真正的交付 %s', (source, title, name) => {
    const r = parse(source)
    expect(tasksOf(r)).toMatchObject([{ title, selected: true }])
    expect(r.materials).toMatchObject([{ name, selected: true }])
    expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(false)
  })
})
