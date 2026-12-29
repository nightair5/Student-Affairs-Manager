import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewFacts'
import { isRecognitionResult } from './schema'

function parse(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知', timezone: 'Asia/Shanghai',
    referenceTime: new Date('2026-03-08T00:00:00Z'), projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  for (const ref of result.evidence) expect(content).toContain(ref.quote)
  return result
}

describe('材料之间的关系独立于每份文件的格式', () => {
  it.each(['（PDF或DOCX）', '（PDF和DOCX）', '(PDF, DOCX)', '（PDF、DOCX二选一）',
    '（PDF／DOCX）', '(PDF 与 DOCX)', '（PDF，DOCX）'])('同一截止、两份必交材料 %s', spec => {
    const clause = '请于4月7日17点前提交报名表' + spec + '和成绩单（PDF）'
    const result = parse(clause + '。')
    expect(tasksOf(result)).toHaveLength(1)
    expect(result.timePoints.map(point => point.normalizedValue)).toEqual(['2026-04-07T17:00:00+08:00'])
    expect(result.materials.map(m => [m.name, m.required, m.selected, m.formatRequirements, m.quantity])).toEqual([
      ['报名表', true, true, ['PDF', 'DOCX'], null], ['成绩单', true, true, ['PDF'], null],
    ])
    for (const file of result.materials) {
      expect(result.evidence.some(e => file.evidenceIds.includes(e.id) && e.quote === clause)).toBe(true)
    }
    expect(result.ambiguities.filter(a => a.field === '材料选择')).toEqual([])
  })

  it.each(['PDF和DOCX格式的', 'PDF或DOCX格式的', 'PDF及DOCX格式的', '（PDF或DOCX）'])('同一份材料的前置格式 %s', spec => {
    const result = parse('请提交' + spec + '报名表，报名表截止4月8日17点。')
    expect(result.materials).toMatchObject([{ name: '报名表', formatRequirements: ['PDF', 'DOCX'], selected: true }])
    expect(result.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-08T17:00:00+08:00'])
  })

  it('保留外层任选和各自的完整原句，不改变必交项', () => {
    const group = '（成绩单（PDF或DOCX）或奖状（JPG、PNG），二选一）'
    const result = parse('请提交申请书和' + group + '。')
    expect(result.materials.map(m => [m.name, m.selected, m.formatRequirements])).toEqual([
      ['申请书', true, []], ['成绩单', false, ['PDF', 'DOCX']], ['奖状', false, ['JPG', 'PNG']],
    ])
    const choice = result.ambiguities.find(a => a.field === '材料选择')
    expect(choice?.options).toEqual(['成绩单', '奖状'])
    expect(result.evidence.find(e => choice?.evidenceIds.includes(e.id))?.quote).toBe(group)
  })

  it('材料之间的或继续要求用户选择，格式关系不改变分组', () => {
    const result = parse('请提交申请书，另附身份证（PDF或JPG）或学生证（PNG）。')
    expect(result.materials.map(m => [m.name, m.selected, m.formatRequirements])).toEqual([
      ['申请书', true, []], ['身份证', false, ['PDF', 'JPG']], ['学生证', false, ['PNG']],
    ])
    expect(result.ambiguities.filter(a => a.field === '材料选择').map(a => a.options)).toEqual([['身份证', '学生证']])
  })

  it('命名和各自截止继续按对应材料归属，格式不串项', () => {
    const result = parse('请提交报名表（PDF或DOCX）与成绩单（JPG、PNG），报名表截止4月8日17点，成绩单截止4月9日18点。成绩单命名为学号。')
    expect(tasksOf(result).map(t => [t.title, t.materialTempIds, t.timePointTempIds])).toEqual([
      ['提交报名表', [result.materials[0].tempId], [result.timePoints[0]?.tempId]],
      ['提交成绩单', [result.materials[1].tempId], [result.timePoints[1]?.tempId]],
    ])
    expect(result.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-08T17:00:00+08:00', '2026-04-09T18:00:00+08:00'])
    expect(result.materials.map(m => [m.formatRequirements, m.namingRequirements])).toEqual([
      [['PDF', 'DOCX'], []], [['JPG', 'PNG'], ['学号']],
    ])
  })

  it('按需另附的选项不变成必须二选一', () => {
    const result = parse('请提交申请书，按需另附成绩单（PDF和DOCX）或奖状（JPG）。')
    expect(result.materials.map(m => [m.name, m.required, m.selected, m.formatRequirements])).toEqual([
      ['申请书', true, true, []], ['成绩单', false, false, ['PDF', 'DOCX']], ['奖状', false, false, ['JPG']],
    ])
    expect(result.ambiguities.filter(a => a.field === '材料选择')).toEqual([])
  })

  it('补充签字要求时保留载有格式关系的原句', () => {
    const result = parse('请提交报名表（PDF或DOCX），报名表需签字。')
    const [file] = result.materials
    expect(file.formatRequirements).toEqual(['PDF', 'DOCX', '报名表需签字'])
    expect(result.evidence.filter(e => file.evidenceIds.includes(e.id)).map(e => e.quote))
      .toEqual(['请提交报名表（PDF或DOCX）', '报名表需签字'])
  })

  it('原截止与后来日期不同时不覆盖', () => {
    const result = parse('请于4月7日17点前提交报名表（PDF或DOCX），报名表截止4月8日17点。')
    expect(result.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-07T17:00:00+08:00'])
    expect(result.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })

  it('单独的 PPT 仍是材料，非格式备注和独立日期不被吞并', () => {
    const result = parse('请提交PPT和照片（白底）。请于4月8日17点前提交报名表（PDF）。')
    expect(result.materials.map(m => m.name)).toEqual(['PPT', '照片（白底）', '报名表'])
    expect(tasksOf(result).map(t => t.timePointTempIds.length)).toEqual([0, 1])
  })

  it('不能凭单一截止把多份材料一起排期', () => {
    const result = parse('请提交报名表（PDF和DOCX）及成绩单（PNG），成绩单截止4月8日17点。')
    expect(result.timePoints).toEqual([])
    expect(result.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })
})
