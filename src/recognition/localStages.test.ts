import { describe, expect, it } from 'vitest'
import { buildLocalRecognition, postProcessRecognition } from './pipeline'
import { createLocalStages } from './localStages'
import { validateRecognitionQuality } from './qualityValidator'
import { isRecognitionResult } from './schema'
import { tasksOf } from './reviewSelection'

function parse(content: string, sourceTitle = '课程项目') {
  const result = buildLocalRecognition({ content, sourceTitle, sourceType: 'text', timezone: 'Asia/Shanghai',
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), projects: [] })
  expect(isRecognitionResult(result)).toBe(true)
  expect(new Set(tasksOf(result).map(t => t.tempId)).size).toBe(tasksOf(result).length)
  for (const stage of result.milestones) {
    expect(stage.tasks.length).toBeGreaterThan(0)
    expect(stage.evidenceIds.every(id => result.evidence.some(e => e.id === id && content.includes(e.quote)))).toBe(true)
  }
  return result
}

describe('local project stages reflect actions that can actually be confirmed', () => {
  it('does not present a lecture as an empty defense stage', () => {
    const result = parse('请于9月1日15:00参加课程说明会。')
    expect(result.milestones).toEqual([])
    expect(result.events).toHaveLength(1)
  })
  it('preserves the event and the preparation without inventing a defense', () => {
    const result = parse('请于4月10日准备讲座问题。4月11日15点参加讲座。')
    expect(tasksOf(result).map(t => t.title)).toEqual(['准备讲座问题'])
    expect(result.events).toHaveLength(1)
    expect(result.milestones.every(stage => !stage.title.includes('答辩'))).toBe(true)
  })
  it('keeps a single delivery flat while retaining its links to the source', () => {
    const result = parse('请在5月9日17点前提交课程报告。')
    expect(result.milestones).toEqual([])
    expect(tasksOf(result).map(t => t.title)).toEqual(['提交课程报告'])
    expect(result.timePoints[0].relatedTaskTempIds).toEqual([result.standaloneTasks[0].tempId])
  })
  it('keeps a named application stage for a full dossier without making the documents tasks', () => {
    const result = parse('所需材料：申请表、在读证明、获奖证明。请在4月8日前完成交流项目申请。')
    expect(tasksOf(result)).toHaveLength(1)
    expect(result.materials).toHaveLength(3)
    expect(result.milestones.map(m => m.title)).toEqual(['申请提交'])
  })
  it('keeps one simple action flat even if a single attachment was named', () => {
    expect(parse('请在4月10日前提交申请表。').milestones).toEqual([])
  })
  it('keeps distinct versions of a deliverable in dated order', () => {
    const result = parse('5月10日17点前提交论文终稿。请在5月3日17点前提交论文初稿。')
    expect(result.milestones.map(m => m.title)).toEqual(['论文初稿', '论文终稿'])
    expect(result.milestones.map(m => m.order)).toEqual([1, 2])
    expect(result.timePoints.map(t => t.relatedTaskTempIds[0])).toEqual(['task-1', 'task-2'])
    expect(result.milestones.map(m => m.tasks[0].tempId)).toEqual(['task-2', 'task-1'])
  })
  it('uses the work named in each row instead of putting the whole table under decisions', () => {
    const result = parse('节点｜时间｜事项\n1｜5月8日｜确定选题\n2｜5月12日｜交开题报告\n3｜5月18日｜交问卷初稿')
    expect(result.milestones.map(m => m.title)).toEqual(['选题', '开题报告', '问卷初稿'])
  })
  it('preserves source order when a missing date prevents chronological sorting', () => {
    const result = parse('请提交问卷初稿。5月5日提交论文终稿。')
    expect(tasksOf(result).map(t => t.title)).toEqual(['提交问卷初稿', '提交论文终稿'])
  })
  it('does not change grouping decisions for standalone work', () => {
    const result = parse('明天领取资料。后天提交海报。', '手动粘贴消息')
    expect(result.projectMatch.decision).toBe('standalone_task')
    expect(result.standaloneTasks).toHaveLength(2)
    expect(result.milestones).toEqual([])
  })
})

describe('stage names supplied by the notice', () => {
  it('keeps a single named stage and excludes unrelated tasks from it', () => {
    const result = parse('请于4月1日提交海报。请于4月2日领取资料。')
    const tasks = tasksOf(result)
    const labels = new Map([[tasks[0].tempId, '初赛']])
    for (const list of [tasks.slice(0, 1), tasks]) {
      const stages = createLocalStages(list, result.timePoints, labels)
      expect(stages).toMatchObject([{ title: '初赛', objective: '提交海报', tasks: [tasks[0]] }])
      expect(stages[0].evidenceIds).toEqual(tasks[0].evidenceIds)
    }
  })
  it('groups the same named stage over interleaved dates without moving other actions into it', () => {
    const result = parse('4月1日提交海报。4月3日上传作品。4月5日领取资料。')
    const tasks = tasksOf(result)
    const labels = new Map(tasks.map((task, i) => [task.tempId, i === 1 ? '复赛' : '初赛']))
    const stages = createLocalStages(tasks, result.timePoints, labels)
    expect(stages.map(m => [m.order, m.title, m.tasks.map(t => t.title)])).toEqual([
      [1, '初赛', ['提交海报', '领取资料']], [2, '复赛', ['上传作品']],
    ])
    expect(stages[0].evidenceIds).toEqual([...tasks[0].evidenceIds, ...tasks[2].evidenceIds])
  })
  it('keeps the existing behavior for empty or unmatched labels', () => {
    const result = parse('请于4月1日提交海报。请于4月2日领取资料。')
    const tasks = tasksOf(result)
    const labels = new Map([['missing', '复赛'], [tasks[0].tempId, '  ']])
    expect(createLocalStages(tasks, result.timePoints, labels)).toEqual(result.milestones)
    expect(createLocalStages(tasks.slice(0, 1), result.timePoints, new Map())).toEqual([])
  })
  it('retains the two independent submissions at the same time in explicitly named rounds', () => {
    const content = '初赛：请于4月10日17点提交报名表。决赛：请于4月10日17点提交报名表。'
    const result = parse(content)
    expect(result.milestones.map(m => m.title)).toEqual(['初赛', '决赛'])
    expect(tasksOf(result).map(t => [t.title, t.selected])).toEqual([['提交报名表', true], ['提交报名表', true]])
    expect(result.conflicts).toEqual([])
    expect(validateRecognitionQuality(result, content).issues).toEqual([])
    const snapshot = structuredClone(result)
    expect(postProcessRecognition(result, content)).toEqual(snapshot)
  })
  it('scopes duplicate warnings to each actual round when attachments differ', () => {
    const content = ['初赛', '决赛'].map(name =>
      name + '：请于4月10日17点提交申请表。' + name + '：请于4月10日17点提交申请表并附上简历。').join('')
    const result = parse(content)
    expect(tasksOf(result).map(t => t.selected)).toEqual([true, false, true, false])
    expect(result.conflicts.map(c => c.entityTempIds)).toEqual(result.milestones.map(m => m.tasks.map(t => t.tempId)))
  })
  it('keeps an unlabelled duplicate for manual review without hiding either explicit round', () => {
    const content = '请于4月10日17点提交报名表。初赛：请于4月10日17点提交报名表。决赛：请于4月10日17点提交报名表。'
    const result = parse(content)
    expect(result.standaloneTasks).toMatchObject([{ selected: false }])
    expect(result.milestones.map(m => [m.title, m.tasks[0].selected])).toEqual([['初赛', true], ['决赛', true]])
    expect(result.conflicts.map(c => c.entityTempIds)).toEqual([tasksOf(result).map(t => t.tempId)])
  })
})
