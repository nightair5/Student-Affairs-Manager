import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { isRecognitionResult } from './schema'
import { tasksOf } from './reviewSelection'

function parse(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '通知', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  for (const ref of result.evidence) expect(content).toContain(ref.quote)
  return { ...result, tasks: tasksOf(result) }
}

describe('delivery context with attachments and a later action', () => {
  it.each([
    ['交通补贴复核所需材料见附件，包括申请表、票据复印件；办理期限5月8日前。', '交通补贴复核', ['申请表', '票据复印件']],
    ['交换备案所需材料为学习协议及知情函，各一份。备案手续应于5月8日前办结。', '交换备案', ['学习协议', '知情函']],
    ['补助复核5月8日前办，附件里列了两样：申请表、票据复印件。', '补助复核', ['申请表', '票据复印件']],
    ['协议、知情函都要一份，凑齐后5月8日前把校外实习备案办了。', '校外实习备案', ['协议', '知情函']],
    ['请于5月8日前办理交流备案，附件材料清单为登记表、协议及知情函。', '交流备案', ['登记表', '协议', '知情函']],
  ] as const)('keeps the subject and list together for %s', (source, object, names) => {
    const result = parse(source)
    expect(result.tasks.map(task => task.actionObject)).toEqual([object])
    expect(result.materials.map(material => material.name)).toEqual(names)
    expect(result.timePoints.map(time => time.normalizedValue)).toEqual(['2026-05-08'])
    expect(result.materials.every(material => material.relatedTaskTempIds.includes(result.tasks[0].tempId))).toBe(true)
    expect(result.tasks[0].description).toContain(object)
  })

  it('keeps the parenthesized deadline and attachment on the action it qualifies', () => {
    const result = parse('制作一张流程图并附来源说明（提交窗口：5月8日17:30前）。')
    expect(result.tasks.map(task => task.title)).toEqual(['制作流程图'])
    expect(result.timePoints.map(time => time.normalizedValue)).toEqual([expect.stringMatching(/^2026-05-08T17:30/)])
    expect(result.materials.map(material => material.name)).toEqual(['流程图', '来源说明'])
    expect(result.tasks[0].description).toContain('5月8日17:30前')
  })

  it('keeps an explicit delivery list together without creating bare material tasks', () => {
    const result = parse('（5月8日17点前截止）交付内容是调研报告和数据来源说明。')
    expect(result.tasks).toHaveLength(1)
    expect(result.tasks[0].actionVerb).toMatch(/交付|提交/)
    expect(result.tasks[0].selected).toBe(false)
    expect(result.materials.map(material => material.name)).toEqual(['调研报告', '数据来源说明'])
    expect(result.timePoints[0].normalizedValue).toMatch(/^2026-05-08T17:00/)
  })

  it('keeps reversed specifications and the inferred portal deadline distinct', () => {
    const result = parse('A4横版、PDF、文件名“专业_学号”是调研报告规格；5月8日17点后关闭上传。')
    expect(result.tasks.map(t => [t.title, t.selected])).toEqual([['上传调研报告', false]])
    expect(result.materials).toMatchObject([{ name: '调研报告', formatRequirements: ['A4', '横版', 'PDF'], namingRequirements: ['专业_学号'] }])
    expect(result.timePoints[0].normalizedValue).toMatch(/^2026-05-08T17:00/)
  })

  it('keeps both original references when resolving a same-day clock from a later clause', () => {
    const result = parse('同日15:00上传作品，5月8日11:30领取证明。')
    const time = result.timePoints[0]
    const quotes = result.evidence.filter(ref => time.evidenceIds.includes(ref.id)).map(ref => ref.quote)
    expect(quotes).toEqual(['同日15:00上传作品', '5月8日11:30'])
  })

  it.each([
    '5月8日17点后停止上传。',
    '请在5月8日17点前上传至学院网站。',
    '汇报材料格式说明要PDF。',
    '系统将于明天关闭上传。',
    'A4、PDF是报告和海报规格；5月8日17点后关闭上传。',
    '参考海报要PDF，明天前上传。',
  ])('does not invent an object for %s', content => {
    expect(parse(content).tasks).toEqual([])
  })

  it('does not make a signature into an action on the word 办', () => {
    const r = parse('导师签字要在5月8日11:30前办。')
    expect(r.tasks.map(t => t.title)).toEqual(['完成导师签字'])
    expect(r.materials).toEqual([])
  })

  it.each([
    '备案所需材料为协议、知情函，格式见附件。',
    '补助复核所需材料包括申请表。学院将统一办理。',
    '交通补助复核所需材料为登记表、发票。无需办理。',
    '打样模板、填写说明仅供参考。办事窗口5月8日暂停。',
    '规格为A1、PDF、文件名按学号。5月8日17点系统维护。',
  ])('does not create actions from a list or organizer activity in %s', content => {
    expect(parse(content).tasks).toEqual([])
  })

  it('does not carry a pending list past a different notice or onto unrelated work', () => {
    const result = parse('复核所需材料为申请表、证明。\n另一个通知：请于5月9日17点前提交论文。')
    expect(result.tasks.map(task => task.title)).toEqual(['提交论文'])
    expect(result.materials.map(material => material.name)).toEqual(['论文'])
  })

  it('does not let trailing list text capture the next action', () => {
    const result = parse('请于5月6日前办理交流备案，附件材料清单为登记表、协议。5月8日17点前提交论文。')
    expect(result.tasks.map(task => task.title)).toEqual(['办理交流备案', '提交论文'])
    expect(result.materials.map(material => [material.name, material.relatedTaskTempIds])).toEqual([
      ['登记表', [result.tasks[0].tempId]], ['协议', [result.tasks[0].tempId]], ['论文', [result.tasks[1].tempId]],
    ])
  })
})
