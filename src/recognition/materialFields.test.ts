import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function read(content: string) {
  const result = buildLocalRecognition({ content, sourceType: 'text', sourceTitle: '匿名材料通知',
    projects: [], timezone: 'Asia/Shanghai', referenceTime: new Date('2026-03-08T08:00:00+08:00') })
  expect(isRecognitionResult(result)).toBe(true)
  for (const e of result.evidence) expect(content).toContain(e.quote)
  const tasks = tasksOf(result)
  function owned(title: string) {
    const task = tasks.find(t => t.title === title)!
    return result.materials.filter(m => task.materialTempIds.includes(m.tempId) && m.relatedTaskTempIds.includes(task.tempId))
  }
  return { ...result, titles: tasks.map(t => t.title), owned }
}

describe('独立材料说明按明确名称核对归属', () => {
  it('不会将社团报名表的附件发往课程系统', () => {
    const r = read('请于4月8日17点前提交论文，提交渠道：课程系统。\n\n社团报名表须附学生证复印件。\n请于4月10日12点前提交社团报名表，提交渠道：社团平台。')
    expect(r.owned('提交论文').map(m => [m.name, m.submissionChannel])).toEqual([['论文', '课程系统']])
    expect(r.owned('提交社团报名表').map(m => [m.name, m.submissionChannel])).toEqual([['社团报名表', '社团平台'], ['学生证复印件', '社团平台']])
    expect(r.timePoints.map(p => p.rawText)).toEqual(['4月8日17点前', '4月10日12点前'])
  })

  it.each(['请上传实习报告。\n@请提交海报。', '请提交海报。\n请上传实习报告。\n@', '@请上传实习报告。\n请提交海报。'])('前后顺序不影响材料和原文 %s', pattern => {
    const lines = ['海报另附设计说明', '海报格式：A1竖版PDF', '海报命名格式：学号姓名', '海报上传平台：竞赛系统']
    const r = read(pattern.replace('@', lines.join('。\n') + '。\n'))
    expect(r.titles).toHaveLength(2)
    expect(r.owned('上传实习报告')).toMatchObject([{ name: '实习报告', formatRequirements: [], namingRequirements: [], submissionChannel: null }])
    const [poster, note] = r.owned('提交海报')
    expect(poster).toMatchObject({ name: '海报', namingRequirements: ['学号姓名'], submissionChannel: '竞赛系统' })
    expect(poster.formatRequirements.join('')).toContain('A1竖版PDF')
    expect(note).toMatchObject({ name: '设计说明', submissionChannel: '竞赛系统', required: true })
    expect(r.evidence.filter(e => poster.evidenceIds.includes(e.id)).map(e => e.quote)).toEqual(expect.arrayContaining(lines.slice(1)))
  })

  it.each(['\n', '；', '。', '\r\n'])('明确材料清单不能转给相邻事项 %j', sep => {
    const r = read(['请上传实习报告', '复赛材料清单：演示文稿、承诺书', '请提交复赛材料'].join(sep))
    expect(r.owned('提交复赛材料').map(m => m.name)).toEqual(expect.arrayContaining(['演示文稿', '承诺书']))
    expect(r.owned('上传实习报告').map(m => m.name)).toEqual(['实习报告'])
  })

  it.each([
    ['请上传实习报告。\n\n格式：PDF。\n请提交海报。', '格式：PDF'],
    ['请上传实习报告。\n复赛材料清单：演示文稿、承诺书。\n\n1. 请核对课程表。', '复赛材料清单：演示文稿、承诺书'],
    ['请提交海报。\n请上传海报。\n海报格式：PDF。', '海报格式：PDF'],
    ['请提交海报。\r\n\r\n海报另附演示文稿。', '海报另附演示文稿'],
    ['请提交海报。\n \n另附演示文稿。', '另附演示文稿'],
    ['请提交海报初稿。\n海报格式：PDF。', '海报格式：PDF'],
    ['初赛：\n提交海报。\n复赛：\n海报格式：PDF。\n上传报告。', '海报格式：PDF'],
  ])('不猜测多义或跨段的归属 %s', (source, quote) => {
    const r = read(source)
    expect(r.materials.some(m => /演示文稿|承诺书/u.test(m.name) || m.formatRequirements.length)).toBe(false)
    const note = r.ambiguities.find(a => a.field === '材料归属')
    expect(r.evidence.filter(e => note?.evidenceIds.includes(e.id)).map(e => e.quote)).toContain(quote)
    expect(r.quality.reviewReasons).toContain('请核对材料归属')
  })

  it('同一动作中的多件材料只改所指文件，提交渠道不能套给其他文件', () => {
    const r = read('请上传海报和报告。\n海报格式：PDF。\n报告提交渠道：教学平台。')
    expect(r.titles).toEqual(['上传海报和报告'])
    expect(r.materials.map(m => [m.name, m.formatRequirements.join(''), m.submissionChannel])).toEqual([['海报', 'PDF', null], ['报告', '', '教学平台']])
  })
  it('具名渠道冲突保留人工核对入口', () => {
    const r = read('请提交海报，提交渠道：课程系统。\n海报提交渠道：竞赛平台。')
    expect(r.titles).toEqual(['提交海报'])
    expect(r.materials[0].submissionChannel).toBeNull()
    expect(r.ambiguities.some(a => a.field === '提交渠道')).toBe(true)
  })
  it.each(['请提交论文，另附学术诚信承诺书。', '请提交论文。\n论文须附学术诚信承诺书。'])('保留明确必交附件 %s', source => {
    expect(read(source).owned('提交论文').map(m => [m.name, m.selected])).toEqual([['论文', true], ['学术诚信承诺书', true]])
  })
  it('条件限定跟随被点名的材料，原句保留条件', () => {
    const source = '请提交论文。若使用校外数据，社团报名表须附授权书。请提交社团报名表。'
    const r = read(source)
    expect(r.owned('提交论文').map(m => m.name)).toEqual(['论文'])
    const auth = r.owned('提交社团报名表')[1]
    expect(auth).toMatchObject({ name: '授权书', selected: false, required: false })
    expect(r.evidence.filter(e => auth.evidenceIds.includes(e.id)).map(e => e.quote)).toContain('若使用校外数据，社团报名表须附授权书')
  })
  it.each(['请提交论文，论文须附视频、海报，二选一。', '论文必须附上视频、海报，二选一。请提交论文。', '论文需附视频、海报（二选一）。请提交论文。'])('选一限定只约束对应附件 %s', source => {
    const r = read(source)
    expect(r.owned('提交论文').map(m => [m.name, m.selected])).toEqual([['论文', true], ['视频', false], ['海报', false]])
    expect(r.ambiguities.find(a => a.field === '材料选择')?.options).toEqual(['视频', '海报'])
  })
  it('同名材料各自保留本阶段的具体要求', () => {
    const r = read('初赛：\n提交海报。\n海报格式：PDF。\n复赛：\n提交海报。\n海报格式：JPG。')
    expect(r.materials.map(m => m.formatRequirements)).toEqual([['PDF'], ['JPG']])
    expect(r.ambiguities.some(a => a.field === '材料归属')).toBe(false)
  })
  it('个别文件的渠道冲突不抹去其他文件的已知渠道', () => {
    const r = read('请提交海报和报告，提交渠道：课程系统。报告提交渠道：教学平台。')
    expect(r.materials.map(m => [m.name, m.submissionChannel])).toEqual([['海报', '课程系统'], ['报告', null]])
    expect(r.ambiguities.some(a => a.field === '提交渠道')).toBe(true)
  })
  it('条件、否定与任选不变成必交要求', () => {
    const r = read('请提交报名表。使用校外数据的同学还要随表附授权书。报名表无需附学生证复印件。')
    expect(r.owned('提交报名表').map(m => [m.name, m.selected])).toEqual([['报名表', true], ['授权书', false]])
    const choice = read('申请表须附视频或海报。请提交申请表。')
    expect(choice.owned('提交申请表').map(m => [m.name, m.selected])).toEqual([['申请表', true], ['视频', false], ['海报', false]])
    expect(choice.ambiguities.find(a => a.field === '材料选择')?.options).toEqual(['视频', '海报'])
  })
})
