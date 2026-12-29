import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function read(content: string) {
  const result = buildLocalRecognition({ content, sourceType: 'text', sourceTitle: '通知', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai' })
  expect(isRecognitionResult(result)).toBe(true)
  return { tasks: tasksOf(result), result }
}

describe('separate eligibility from the requested action', () => {
  it.each(['申请人如获入选', '参赛者若获奖', '同学们如果收到通知', '候选人如通过初审'])('retains the qualifier %s', premise => {
    const { tasks, result } = read(premise + '，请在公布后48小时内回复是否参加。请于4月7日提交周报。')
    expect(tasks.map(task => [task.title, task.selected])).toEqual([['回复是否参加', false], ['提交周报', true]])
    expect(result.ambiguities.some(item => item.field === '适用对象' && item.message.includes(premise))).toBe(true)
    expect(tasks[0].description).toContain(premise)
  })
  it.each(['仅限复赛入围团队办理参赛资格确认', '进入复赛的团队须完成参赛资格确认',
    '只限入围学生确认参赛资格'])('does not swallow the predicate in %s', clause => {
    const { tasks, result } = read(clause + '，办理期限截至10月11日12:00。')
    expect(tasks.map(task => [task.actionVerb, task.actionObject, task.selected])).toEqual([['确认', '参赛资格', false]])
    expect(result.timePoints[0]?.normalizedValue).toContain('10-11T12:00')
    expect(tasks[0].description).toContain(clause)
  })
  it('distinguishes the holder of a qualification from the qualification', () => {
    const { tasks } = read('入围复赛者的参赛资格确认窗口在10月11日12:00关闭。')
    expect(tasks[0]).toMatchObject({ title: '确认参赛资格', selected: false, inferenceLevel: 'strong_inference' })
  })
  it.each(['仅限申请人办理。', '申请人如果入选。', '仅限获奖者查阅。', '仅限入围队伍办理，无需确认参赛资格。'])('does not invent work for %s', text => {
    expect(read(text).tasks).toEqual([])
  })
  it('does not turn routine requests or a transfer of evidence into an eligibility check', () => {
    const { tasks } = read('申请人如期提交参赛资格确认表。')
    expect(tasks[0]).toMatchObject({ title: '提交参赛资格确认表', selected: true })
  })
})
