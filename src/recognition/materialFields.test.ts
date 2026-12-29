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

describe('独立交件动作中的课程材料', () => {
  it('会后提交的讲义单独归属，不借用报告截止时间', () => {
    const report = '2027年2月2日16点提交课程报告'
    const handout = '2027年2月3日18点开会后提交复习讲义'
    const r = read(report + '并' + handout + '。')
    expect(r.titles).toEqual(['提交课程报告', '提交复习讲义'])
    expect(r.materials).toHaveLength(2)
    expect(r.owned('提交课程报告')).toMatchObject([{ name: '课程报告', selected: true }])
    const [item] = r.owned('提交复习讲义')
    expect(item).toMatchObject({ name: '复习讲义', selected: true, required: true })
    expect(r.evidence.some(e => item.evidenceIds.includes(e.id) && e.quote === handout)).toBe(true)
    expect(r.timePoints).toMatchObject([{ rawText: '2027年2月2日16点', relatedMaterialTempIds: [r.materials[0].tempId] }])
  })

  it.each(['截图', '讲义', '纪要', '课件', '作业'])('材料标题的日期只作名称，保留单独的提交期限 %s', suffix => {
    const name = '4月8日的答辩' + suffix
    const r = read('请于明天17点前提交' + name + '。')
    expect(r.titles).toEqual(['提交' + name])
    expect(r.owned('提交' + name)).toMatchObject([{ name, selected: true }])
    expect(r.timePoints.map(item => item.normalizedValue)).toEqual(['2026-03-09T17:00:00+08:00'])
    expect(r.events).toEqual([])
  })

  it('保留明确的上传渠道、讲义格式和打印材料', () => {
    const r = read('请在课程平台上传复习讲义。复习讲义格式为PDF。请打印讲义和答题卡。')
    expect(r.owned('上传复习讲义')).toMatchObject([
      { name: '复习讲义', submissionChannel: '课程平台', formatRequirements: ['PDF'] },
    ])
    expect(r.owned('打印讲义和答题卡').map(m => [m.name, m.submissionChannel])).toEqual([['讲义', null], ['答题卡', null]])
  })

  it.each(['如果参加培训，请打印复习讲义。', '入围团队请上传复习讲义。', '可选提交复习讲义。'])('有条件或可选的材料不预选 %s', quote => {
    const r = read(quote)
    expect(r.materials).toMatchObject([{ name: '复习讲义', selected: false }])
  })

  it('只在完整的材料选项之间提供选择', () => {
    const r = read('请提交讲义或课程报告（二选一）。')
    expect(r.materials.map(m => [m.name, m.selected, m.required])).toEqual([['讲义', false, false], ['课程报告', false, false]])
    expect(r.ambiguities.find(a => a.field === '材料选择')?.options).toEqual(['讲义', '课程报告'])
  })

  it.each([
    ['提交申请和讲义', ['讲义']], ['提交报名信息和作业', ['作业']],
    ['提交信息表和推荐信', ['信息表', '推荐信']], ['提交个人信息和申请书', ['申请书']],
    ['打印讲义和报名信息', ['讲义']], ['提交PDF讲义', ['讲义']],
  ] as const)('逐个识别交件对象 %s', (body, names) => {
    expect(read(body).materials.map(m => m.name)).toEqual(names)
  })

  it.each([
    '提交申请', '提交报名', '提交个人信息', '上传信息', '打印报名信息', '请上传至教学平台',
    '提交讲义申请', '确认是否需要打印讲义', '回复是否收到报告', '回复是否需要提交复习讲义',
    '开会后无需提交讲义', '讲义格式为PDF', '老师统一上传讲义',
  ])('不把流程、信息、渠道或询问内容当成交件材料 %s', body => {
    expect(read(body).materials).toEqual([])
  })
})

describe('明确的并列打印与上传', () => {
  it('不会把申请和打印合成材料名', () => {
    const r = read('提交申请并打印复习讲义。')
    expect(r.titles).toEqual(['提交申请', '打印复习讲义'])
    expect(r.owned('提交申请')).toEqual([])
    expect(r.owned('打印复习讲义')).toMatchObject([{ name: '复习讲义' }])
  })

  it('打印与上传各自归属，合并打印保留原句', () => {
    const r = read('上传讲义并打印课程报告。')
    expect(r.owned('上传讲义')).toMatchObject([{ name: '讲义' }])
    expect(r.owned('打印课程报告')).toMatchObject([{ name: '课程报告' }])
    expect(read('请合并打印讲义。').evidence.some(e => e.quote === '请合并打印讲义')).toBe(true)
  })

  it('信息接收人不是材料，信息截图是明确文件', () => {
    expect(read('请上传个人信息给班长。').materials).toEqual([])
    expect(read('请上传课程信息截图。').materials).toMatchObject([{ name: '课程信息截图' }])
  })
})

it('不把否定或背景中的并列打印拆成义务，保留并行课程名称', () => {
  expect(read('无需提交申请并打印讲义。').titles).toEqual([])
  expect(read('通知仅供查询：提交报名并打印讲义。').titles).toEqual([])
  expect(read('请打印并行计算讲义。').materials).toMatchObject([{ name: '并行计算讲义' }])
})

describe('任务对象和实际需准备的材料', () => {
  it.each([
    '确定研究问题', '定研究问题', '确认研究问题', '确定论文题目', '确认论文选题', '确定论文主题',
    '确定论文标题', '确认报告时间', '确定论文初稿的提交时间', '确定论文提交日期', '核对答辩报告时间',
    '准备两个问题', '准备讲座问题', '准备两个口头问题', '准备三项现场口头问题', '确定调查对象', '确认选题',
  ])('保留“%s”任务和截止，不另建同名文件', title => {
    const r = read('请于明天17点前' + title + '。')
    expect(tasksOf(r)).toMatchObject([{ title, selected: true, materialTempIds: [] }])
    expect(r.timePoints).toMatchObject([{ normalizedValue: '2026-03-09T17:00:00+08:00', relatedMaterialTempIds: [] }])
    expect(r.materials).toEqual([])
  })

  it.each([
    ['提交', '问题清单'], ['携带', '研究计划书'], ['上传', '研究问题表'], ['完成', '访谈提纲'],
    ['确认', '选题报告'], ['确定', '问题清单'], ['准备', '访谈提纲'], ['准备', '问题清单'],
    ['上传', '问题截图'], ['提交', '研究问题'], ['填写', '论文题目确认表'], ['核对', '报告时间表'],
  ])('保留文件或明确交件 %s%s', (verb, name) => {
    const r = read('请' + verb + name + '。')
    expect(r.owned(verb + name)).toMatchObject([{ name, selected: true, required: true }])
  })

  it.each(['三条讨论问题', '两组访谈问题', '5个面试问题', '四个研讨问题', '书面问题', '纸质版问题'])(
    '有明确用途和数量，或已指明载体时保留“%s”', name => {
      const r = read('请于明天17点前准备' + name + '。')
      expect(r.owned('准备' + name)).toMatchObject([{ name, selected: true }])
    },
  )

  it('并列对象与另附要求按各自语义处理', () => {
    const r = read('请确定研究问题和访谈提纲。请确认论文题目，另附研究计划书。')
    expect(r.owned('确定研究问题和访谈提纲').map(m => m.name)).toEqual(['访谈提纲'])
    expect(r.owned('确认论文题目').map(m => m.name)).toEqual(['研究计划书'])
  })
})

describe('明确交件的计划、心得、总结和笔记', () => {
  it('保留改期后的研究计划、唯一有效截止和各自依据', () => {
    const source = '请于2027年2月10日17点前提交研究计划，顺延一天，改到2027年2月15日'
    const r = read(source + '。')
    expect(r.titles).toEqual(['提交研究计划'])
    expect(r.owned('提交研究计划')).toMatchObject([{ name: '研究计划', required: true, selected: true }])
    const [file] = r.materials
    expect(r.timePoints.map(t => [t.normalizedValue, t.relatedMaterialTempIds])).toEqual([['2027-02-15', [file.tempId]]])
    expect(r.evidence.some(e => file.evidenceIds.includes(e.id) && e.quote.includes('提交研究计划'))).toBe(true)
    expect(r.evidence.some(e => r.timePoints[0].evidenceIds.includes(e.id) && e.quote === source)).toBe(true)
  })

  it.each([
    ['交', '课程心得'], ['提交', '读书笔记'], ['上传', '项目总结'], ['上交', '课堂笔记'],
    ['提交', '参与计划'], ['打印', '复习计划'], ['提交', '实习心得体会'],
  ])('保留明确交件 %s%s', (verb, name) => {
    const r = read('请于明天17点前' + verb + name + '。')
    expect(r.owned(verb + name)).toMatchObject([{ name, selected: true }])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-03-09T17:00:00+08:00'])
  })

  it('同名材料的格式、命名和渠道按原文绑定', () => {
    const r = read('研究计划格式为PDF。请上传研究计划到课程平台。请提交课程心得。课程心得命名：学号姓名。')
    expect(r.owned('上传研究计划')).toMatchObject([
      { name: '研究计划', formatRequirements: ['PDF'], namingRequirements: [], submissionChannel: '课程平台' },
    ])
    expect(r.owned('提交课程心得')).toMatchObject([
      { name: '课程心得', formatRequirements: [], namingRequirements: ['学号姓名'], submissionChannel: null },
    ])
  })

  it.each(['研究计划（PDF）', 'PDF格式的研究计划', 'PDF研究计划'])('对照文件本名和截止，不把格式当成名字 %s', part => {
    const r = read('请提交' + part + '，研究计划截止4月10日。')
    expect(r.titles).toHaveLength(1)
    expect(r.owned(r.titles[0])).toMatchObject([{ name: '研究计划', formatRequirements: ['PDF'] }])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-10'])
  })

  it.each(['PDF或DOCX格式的研究计划', '研究计划（PDF或DOCX）', '研究计划(PDF或者DOCX格式)', '（PDF或DOCX）研究计划'])('文件格式任选不应丢失唯一的必交材料 %s', part => {
    const source = '请提交' + part + '，研究计划截止4月10日'
    const r = read(source + '。')
    expect(r.titles).toHaveLength(1)
    expect(r.owned(r.titles[0])).toMatchObject([
      { name: '研究计划', selected: true, required: true, formatRequirements: ['PDF', 'DOCX'] },
    ])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-10'])
    expect(r.timePoints[0].relatedMaterialTempIds).toEqual([r.materials[0].tempId])
    expect(r.evidence.every(e => source.includes(e.quote))).toBe(true)
  })

  it('通用格式和不同交件二选一不能相互替代', () => {
    const r = read('请于4月10日前提交课程心得或读书笔记（二选一）。')
    expect(r.materials.map(m => [m.name, m.selected, m.required]))
      .toEqual([['课程心得', false, false], ['读书笔记', false, false]])
  })

  it('培训日期在材料名内，不能抢走交件截止', () => {
    const r = read('请于4月20日前提交4月1日培训心得。')
    expect(r.materials.map(m => m.name)).toEqual(['4月1日培训心得'])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-20'])
  })
  it.each(['复习计划', '培训心得'])('同名截止中的动作或活动词不另建事项 %s', name => {
    const r = read('请提交' + name + '，' + name + '截止4月10日。')
    expect(r.titles).toEqual(['提交' + name])
    expect(r.timePoints.map(t => [t.normalizedValue, t.relatedMaterialTempIds]))
      .toEqual([['2026-04-10', [r.owned(r.titles[0])[0].tempId]]])
    expect(r.events).toEqual([])
  })
  it('两个文件各自有明确截止才拆分', () => {
    const r = read('请提交研究计划和项目总结，研究计划4月10日前，项目总结4月15日前。')
    expect(r.titles).toEqual(['提交研究计划', '提交项目总结'])
    expect(r.timePoints.map(t => [t.normalizedValue, t.relatedMaterialTempIds])).toEqual([
      ['2026-04-10', [r.owned('提交研究计划')[0].tempId]], ['2026-04-15', [r.owned('提交项目总结')[0].tempId]],
    ])
  })
  it('不同名称的截止不能生成第二个未要求提交的文件', () => {
    const r = read('请提交研究计划，项目总结截止4月10日。')
    expect(r.titles).toEqual(['提交研究计划'])
    expect(r.materials.map(m => m.name)).toEqual(['研究计划'])
    expect(r.timePoints).toEqual([])
    expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })

  it('选交和材料二选一均不强制勾选', () => {
    expect(read('请选交课程心得。').materials).toMatchObject([{ name: '课程心得', selected: false }])
    expect(read('请提交研究计划或项目总结（二选一）。').materials.map(m => [m.name, m.selected, m.required]))
      .toEqual([['研究计划', false, false], ['项目总结', false, false]])
  })

  it.each(['确定研究计划', '确认论文研究计划', '确定读书笔记'])('保留决定事项，不生成文件 %s', title => {
    const r = read('请于明天17点前' + title + '。')
    expect(r.titles).toEqual([title])
    expect(r.materials).toEqual([])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-03-09T17:00:00+08:00'])
  })
  it.each([
    '计划参加说明会', '请谈谈课程心得', '请口头分享读书心得', '确定计划参加的日期',
    '提交是否愿意参加的计划', '回复是否收到研究计划', '请确认是否需要提交课程心得',
    '请回复你的读书心得', '请提交读书笔记或参加例会', '无需提交研究计划', '计划仅供参考', '提交研究计划申请', '提交个人信息', '研究计划格式为PDF',
  ])('通知背景、询问和流程不成为交件 %s', line => {
    expect(read(line + '。').materials).toEqual([])
  })
})

describe('具名交件的括注格式和截止', () => {
  it.each(['研究计划', '报名表', '复习计划'])('单项保留明确要求及原句证据 %s', name => {
    const head = '请提交' + name
    const label = name + '（PDF）截止4月10日'
    const r = read(head + '，' + label + '。')
    expect(r.titles).toEqual(['提交' + name])
    expect(r.ambiguities).toEqual([])
    expect(r.owned(r.titles[0])).toMatchObject([{ name, formatRequirements: ['PDF'] }])
    const [file] = r.materials
    expect(r.timePoints).toMatchObject([{ normalizedValue: '2026-04-10', relatedMaterialTempIds: [file.tempId] }])
    for (const entity of [file, r.timePoints[0]]) {
      const quotes = r.evidence.filter(e => entity.evidenceIds.includes(e.id)).map(e => e.quote)
      expect(quotes).toContain(head)
      expect(quotes).toContain(label)
    }
  })

  it.each([false, true])('按材料本名关联两项格式、日期和证据，调换顺序 %s', reverse => {
    const labels = ['报名表（PDF）截止4月10日', '成绩单（DOCX）截止4月15日']
    const r = read('请提交报名表和成绩单，' + (reverse ? [...labels].reverse() : labels).join('，') + '。')
    expect(r.titles).toEqual(['提交报名表', '提交成绩单'])
    expect(r.ambiguities).toEqual([])
    expect(r.materials).toHaveLength(2)
    expect(r.timePoints).toHaveLength(2)
    r.titles.forEach((title, i) => {
      const [file] = r.owned(title)
      const time = r.timePoints[i]
      expect(file.formatRequirements).toEqual([i ? 'DOCX' : 'PDF'])
      expect(time).toMatchObject({ normalizedValue: i ? '2026-04-15' : '2026-04-10', relatedMaterialTempIds: [file.tempId] })
      for (const entity of [file, time]) {
        const quotes = r.evidence.filter(e => entity.evidenceIds.includes(e.id)).map(e => e.quote)
        expect(quotes).toContain(labels[i])
        expect(quotes).not.toContain(labels[1 - i])
      }
    })
  })

  it.each(['填写报名表', '填报名表', '填好报名表', '填写申请表', '填写登记表'])('表单格式和日期不应推导第二次提交 %s', verb => {
    const name = verb.slice(-3)
    const source = '请' + verb + '，' + name + '（PDF）截止4月10日'
    const result = read(source + '。')
    expect(result.titles).toEqual(['填写' + name])
    expect(result.materials).toMatchObject([{ name, selected: true, required: true, formatRequirements: ['PDF'] }])
    expect(result.timePoints.map(item => item.normalizedValue)).toEqual(['2026-04-10'])
    expect(result.timePoints[0].relatedMaterialTempIds).toEqual([result.materials[0].tempId])
    expect(result.evidence.every(e => source.includes(e.quote))).toBe(true)
  })

  it('并列说明中要求另交的同名表单仍保留独立动作', () => {
    const result = read('请于4月7日前填写报名表，另于4月10日前提交报名表。')
    expect(result.titles).toEqual(['填写报名表', '提交报名表'])
    expect(result.timePoints.map(item => item.normalizedValue)).toEqual(['2026-04-07', '2026-04-10'])
  })

  it('初次交件也带有相同格式时保留原始任务名称', () => {
    const r = read('请提交报名表（PDF），报名表（PDF）截止4月10日。')
    expect(r.titles).toEqual(['提交报名表（PDF）'])
    expect(r.owned(r.titles[0])).toMatchObject([{ name: '报名表', formatRequirements: ['PDF'] }])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-10'])
  })

  it('保留相同格式、具名渠道及有时刻的混合组', () => {
    const r = read('请提交报名表和成绩单，成绩单截止4月12日，报名表(pdf)截止4月10日17点。报名表文件格式为PDF。成绩单提交渠道：学院邮箱。')
    expect(r.materials).toMatchObject([
      { name: '报名表', formatRequirements: ['PDF'], submissionChannel: null },
      { name: '成绩单', formatRequirements: [], submissionChannel: '学院邮箱' },
    ])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-10T17:00:00+08:00', '2026-04-12'])
  })

  it.each([
    '请提交报名表，报名表（DOCX）截止4月10日。报名表格式为PDF。',
    '报名表格式为PDF。请提交报名表，报名表（DOCX）截止4月10日。',
    '请提交PDF报名表，报名表（DOCX）截止4月10日。',
    '请提交报名表（PDF），报名表（DOCX）截止4月10日。',
    '请提交报名表和成绩单，成绩单（DOCX）截止4月10日，报名表（DOCX）截止4月12日。报名表格式为PDF。',
  ])('已有格式冲突时不局部改写 %s', source => {
    const r = read(source)
    expect(r.titles).toHaveLength(1)
    expect(r.materials[0]).toMatchObject({ name: '报名表', formatRequirements: ['PDF'] })
    if (r.materials[1]) expect(r.materials[1].formatRequirements).toEqual([])
    expect(r.timePoints).toEqual([])
    expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })

  it.each([
    '请提交报名表，成绩单（PDF）截止4月10日。',
    '请提交报名表，报名表提交（PDF）截止4月10日。',
    '请提交报名表，报名表（草稿）截止4月10日。',
    '请提交报名表，报名表（PDF或DOCX）截止4月10日。',
    '请提交报名表，报名表（PDF）截止4月10日？',
    '请提交报名表，报名表（PDF）截止4月31日。',
    '请提交报名表，报名表（PDF）截止4月10日。以上时间暂定。',
    '请提交报名表，报名表（PDF）截止4月10日，报名表（DOCX）截止4月15日。',
    '请提交报名表和成绩单，报名表（PDF）截止4月10日。',
    '请提交报名表和成绩单，报名表（PDF）截止4月10日，报名表（DOCX）截止4月15日。',
    '请提交报名表和成绩单，报名表（PDF）截止4月10日，成绩单（PDF或DOCX）截止4月15日。',
  ])('缺乏唯一明确对应时保留人工核对 %s', source => {
    const r = read(source)
    expect(r.titles).toHaveLength(1)
    expect(r.materials.every(m => !m.formatRequirements.length)).toBe(true)
    expect(r.timePoints).toEqual([])
    expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })
})
