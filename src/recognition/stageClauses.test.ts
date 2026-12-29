import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function recognize(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '手动粘贴消息', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(ref => content.includes(ref.quote))).toBe(true)
  const tasks = tasksOf(result)
  const headings = result.evidence.filter(ref => ref.field === 'milestone')
  return { ...result, tasks, headings }
}

describe('explicit notice stages', () => {
  it.each([
    ["校园创作大赛通知\n报名阶段：4月5日17点前提交报名表。\n初赛阶段：4月9日18点前上传作品视频。\n复赛阶段：入围团队请于4月13日12点前提交答辩稿。\n决赛阶段：4月16日14点参加现场答辩。", ['报名阶段', '初赛阶段', '复赛阶段'], ['提交报名表','上传作品视频','提交答辩稿']],
    ["校史文化节比赛通知\n一、报名\n4月2日前提交报名表。\n二、初赛\n4月10日前上传成片。\n三、复赛（仅限入围团队）\n4月15日前提交讲解稿。\n四、决赛\n4月20日参加答辩。", ['报名', '初赛', '复赛'], ['提交报名表','上传成片','提交讲解稿']],
  ] as const)('uses the original headings, excluding event-only rounds, in %s', (text, labels, titles) => {
    const r = recognize(text)
    expect(r.tasks.map(t => t.title)).toEqual(titles)
    expect(r.tasks.map(t => t.selected)).toEqual([true, true, false])
    expect(r.milestones.map(m => m.title)).toEqual(labels)
    expect(r.events).toHaveLength(1)
    expect(r.events[0].selected).toBe(true)
    expect(r.headings.some(ref => ref.quote.startsWith('决赛') && r.events[0].evidenceIds.includes(ref.id))).toBe(true)
    for (const stage of r.milestones) {
      expect(stage.tasks.every(task => r.headings.some(e => e.quote === stage.title && task.evidenceIds.includes(e.id)))).toBe(true)
    }
    expect(r.ambiguities.some(n => n.field === '适用对象' && n.message.includes('入围团队'))).toBe(true)
  })
  it('does not pool three distinct submissions', () => {
    const r = recognize("创新创业大赛。初赛：4月10日前提交作品；复赛：4月17日前提交作品；决赛：4月25日前提交作品。")
    expect(r.milestones.map(m => [m.title, m.tasks[0].title])).toEqual(['初赛','复赛','决赛'].map(name => [name, '提交作品']))
    expect(r.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-10','2026-04-17','2026-04-25'])
  })
  it('retains the subtitle of an enumerated stage', () => {
    const r = recognize("论文写作课程安排：第一阶段（选题）：9月2日前提交选题报告。第二阶段（中期检查）：9月16日前提交论文初稿。第三阶段（结课）：9月30日前提交论文终稿。")
    expect(r.milestones.map(m => m.title)).toEqual(['第一阶段（选题）','第二阶段（中期检查）','第三阶段（结课）'])
    expect(r.tasks.map(t => t.title)).toEqual(['提交选题报告','提交论文初稿','提交论文终稿'])
  })
  it('distinguishes bracketed headings from file names', () => {
    const r = recognize("课程项目\n【初赛】4月3日17点前上传设计图。\n【复赛】4月4日17点前上传设计图。\n【决赛】4月6日17点前提交作品。")
    expect(r.milestones.map(m => m.title)).toEqual(['初赛','复赛','决赛'])
    expect(r.materials.map(m => m.name)).toEqual(['设计图','设计图','作品'])
    expect(r.materials.map(m => m.relatedTaskTempIds)).toEqual(r.tasks.map(t => [t.tempId]))
  })
  it('leaves unrelated notices and the first task outside the heading', () => {
    const r = recognize('请于3月20日前核对成绩单。\n初赛：\n1. 4月5日前提交申请表。\n2. 4月10日前上传海报。\n\n请于4月15日前领取校园卡。')
    expect(r.standaloneTasks.map(t => t.title)).toEqual(['核对成绩单','领取校园卡'])
    expect(r.milestones.map(m => m.tasks.map(t => t.title))).toEqual([['提交申请表','上传海报']])
  })
  it('does not turn a registration deadline, a real activity or a file into a stage', () => {
    const r = recognize('报名：4月5日截止。答辩：4月16日14点。请于4月7日前提交初赛报名表。')
    expect(r.headings).toEqual([])
    expect(r.events).toHaveLength(1)
    expect(r.tasks).toHaveLength(2)
    expect(r.timePoints).toHaveLength(3)
  })
})

it('resets the earlier speaker, clock and eligibility on an inline round change', () => {
  const r = recognize('复赛：入围选手请于4月10日提交海报，决赛：4月16日现场答辩。')
  expect(r.tasks).toMatchObject([{ title: '提交海报', selected: false }])
  expect(r.events).toMatchObject([{ title: '现场答辩', selected: true }])
  expect(r.headings.map(e => e.quote)).toEqual(['复赛','决赛'])
})

it('keeps multiline action lists together until a new heading or a paragraph break', () => {
  const r = recognize('初赛：\n4月10日前提交图表。\n4月12日前提交作品。\n决赛：\n4月17日前参加答辩。')
  expect(r.milestones.map(m => m.tasks.map(t => t.title))).toEqual([['提交图表','提交作品']])
  expect(r.standaloneTasks).toEqual([])
})

it('keeps a second unnumbered notification separate', () => {
  const r = recognize('复赛（仅限入围团队）：\n4月11日上传海报。\n其他事项：4月13日前核对成绩单。')
  expect(r.standaloneTasks).toMatchObject([{ title: '核对成绩单', selected: true }])
  expect(r.milestones[0].tasks).toMatchObject([{ title: '上传海报', selected: false }])
})

it('splits order and status inside the round, without losing the relative deadline', () => {
  const r = recognize('【复赛】请于4月10日17点前提交申请表并上传设计图。决赛：4月15日前提交作品。')
  expect(r.milestones.map(m => m.tasks.map(t => t.title))).toEqual([['提交申请表', '上传设计图'], ['提交作品']])
  expect(r.tasks.slice(0, 2).every(t => r.timePoints.some(p => t.timePointTempIds.includes(p.tempId) &&
    p.normalizedValue === '2026-04-10T17:00:00+08:00'))).toBe(true)
})
