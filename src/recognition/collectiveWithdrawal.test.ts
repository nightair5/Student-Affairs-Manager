import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewFacts'
import { isRecognitionResult } from './schema'

function read(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名材料要求', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(e => content.includes(e.quote))).toBe(true)
  return { ...result, tasks: tasksOf(result) }
}

const intro = '请于4月7日17点前提交报名表'
const parts = ['。', '，格式为PDF。', '，另附成绩单。', '。报名表须附成绩单。',
  '。报名表格式为PDF。报名表须附成绩单。', '。报名表命名为姓名。', '。报名表提交渠道为教务系统。']

function expectReview(body: string, notice: string) {
  const r = read(body + notice + '。')
  expect(r.tasks.length + r.events.length).toBeGreaterThan(0)
  expect([...r.tasks, ...r.events, ...r.materials, ...r.timePoints].filter(t => t.selected)).toEqual([])
  expect(r.ambiguities.some(a => a.evidenceIds.some(id => r.evidence.some(e => e.id === id && e.quote.includes(notice))))).toBe(true)
  return r
}

describe('整组撤销也适用于独立任务和活动', () => {
  for (const word of ['以上均取消', '上述均已取消', '以上要求作废', '上述安排撤销', '以上均由老师负责', '以上无需学生操作']) {
    it.each(parts)(word + ' 只跨过已归属字段 %s', part => {
      const r = expectReview(intro + part, word)
      expect(r.tasks.map(t => t.title)).toEqual(['提交报名表'])
      expect(r.materials[0].name).toBe('报名表')
      expect(r.timePoints[0].rawText).toBe('4月7日17点前')
    })
  }
  it.each(['，', '。', '；', '。\n', '\n', ', ', '。  '])('相邻的完整撤销语句 %s', sep => {
    expectReview(intro + sep, '以上均取消')
  })
  it.each(['请于4月7日前填写报名表', '请于4月7日前上传调研报告至教学平台', '请于4月8日17点参加答辩',
    '请于4月7日前提交报名表和申请书', '请于4月7日前交回签字表，4月12日前另交成绩单',
    '请于4月7日前上传申请书，4月9日14点参加面试', '请于4月7日前提交报名表，另交申请书'])('保留原始建议供核对并停用对应日程 %s', body => {
    const before = read(body + '。')
    const after = expectReview(body + '。', '以上均取消')
    expect(after.tasks.map(t => t.title)).toEqual(before.tasks.map(t => t.title))
    expect(after.events.map(t => t.title)).toEqual(before.events.map(t => t.title))
    expect(after.timePoints.map(t => t.rawText)).toEqual(before.timePoints.map(t => t.rawText))
  })
  it.each(['以上均取消', '以上均由老师负责'])('同句撤销不越过更新的独立任务 %s', word => {
    const r = read(intro + '。请于4月9日前上传成绩单。' + word + '。请于4月12日前递交申请书。')
    expect(r.tasks.map(t => [t.title, t.selected])).toEqual([['提交报名表', true], ['上传成绩单', false], ['递交申请书', true]])
    expect(r.timePoints.map(t => t.selected)).toEqual([true, false, true])
    expect(r.materials.map(m => m.selected)).toEqual([true, false, true])
  })
  it.each(['以上均未取消', '以上均不取消', '是否取消另行通知', '以上仅供参考', '以上时间不变', '以上取消的仅限旧版',
    '以上均取消后再通知', '其他事项。以上均取消', '候场安排有变。以上均取消', '\n\n以上均取消', '如有变动，以上均取消',
    '仅限未入围同学，以上均取消', '以上成绩单均取消', '以上均取消了报名限制'])('非整组撤销，不影响明确交件 %s', detail => {
    const r = read(intro + '。' + detail + '。')
    expect(r.tasks[0]).toMatchObject({ title: '提交报名表', selected: true })
    expect(r.timePoints[0].selected).toBe(true)
  })
  it('取消疑问需要核对，不能直接宣称已取消', () => {
    const r = read(intro + '。以上均取消？')
    expect(r.tasks[0].selected).toBe(false)
    expect(r.timePoints[0].selected).toBe(false)
    expect(r.ambiguities.some(a => /询问|是否/u.test(a.message))).toBe(true)
  })
  it.each(['一式两份', '一式 3 份', '一式10份'])('份数后接逗号，不能截断撤销 %s', part => {
    const r = expectReview(intro + '至院办，' + part + '，', '以上均取消')
    expect(r.ambiguities.some(a => a.evidenceIds.some(id => r.evidence.some(e => e.id === id && e.quote.includes(part))))).toBe(true)
  })
  it('交件份数后有另一件事，不能越过新事项', () => {
    const r = read(intro + '至院办，一式两份。请于4月10日参加答辩。以上均取消。')
    expect(r.tasks[0].selected).toBe(true)
    expect(r.materials[0].quantity).toBe(2)
    expect(r.events[0].selected).toBe(false)
  })
  it.each(['如未到账', '如未入围', '如果未收到短信'])('有前提 %s 时不按无条件撤销处理', condition => {
    const r = read(intro + '至院办，一式两份，' + condition + '，以上均取消。')
    expect(r.tasks[0].selected).toBe(true)
  })
})
