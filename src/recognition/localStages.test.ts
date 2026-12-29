import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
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
