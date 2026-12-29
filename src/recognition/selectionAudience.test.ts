import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { reviewAudience } from './reviewAudience'
import { isRecognitionResult } from './schema'

function recognize(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai', projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(ref => content.includes(ref.quote))).toBe(true)
  const tasks = [...result.standaloneTasks, ...result.milestones.flatMap(stage => stage.tasks)]
  return { ...result, tasks }
}

describe('eligibility in event names and registration subjects', () => {
  it.each(['入围答辩', '入围陈述', '晋级面试', '入选答辩', '入围现场答辩'])(
    'keeps the schedule for %s but asks who attends', name => {
      const r = recognize(name + '定于4月18日14点在礼堂举行。另请于4月17日前上传简历。')
      expect(r.events).toHaveLength(1)
      expect(r.events[0]).toMatchObject({ title: name, location: '礼堂', selected: false })
      expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-18T14:00:00+08:00', '2026-04-17'])
      expect(reviewAudience(r, r.events[0].evidenceIds)).toContain(name)
      expect(r.tasks.map(t => [t.title, t.selected])).toEqual([['上传简历', true]])
      expect(reviewAudience(r, r.tasks[0].evidenceIds)).toBeUndefined()
    },
  )
  it.each(['截止', '截至', '截至于', '截止到'])('keeps the real registration and deadline for %s', word => {
    const r = recognize('创新展报名' + word + '4月2日，入围答辩4月18日14点在礼堂举行。')
    expect(r.tasks.map(t => [t.title, t.selected])).toEqual([['报名创新展', true]])
    expect(r.events.map(e => [e.title, e.selected])).toEqual([['入围答辩', false]])
    expect(r.timePoints.map(t => [t.type, t.normalizedValue])).toEqual([
      ['registration_deadline', '2026-04-02'], ['event_start', '2026-04-18T14:00:00+08:00'],
    ])
  })
  it.each(['全体报名者', '所有报名者', '报名者', '已报名者', '未报名者'])(
    'does not parse %s as a request to register', who => {
      const r = recognize(who + '均须参加入围答辩，时间为4月18日14点。')
      expect(r.tasks).toHaveLength(0)
      expect(r.events.map(e => [e.title, e.selected])).toEqual([['参加入围答辩', false]])
      expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-18T14:00:00+08:00'])
      expect(reviewAudience(r, r.events[0].evidenceIds)).toContain(who)
    },
  )
  it('distinguishes a registration role from the following task', () => {
    const r = recognize('报名者请于4月8日前提交作品。所有同学请于4月9日前核对成绩单。')
    expect(r.tasks.map(t => [t.title, t.selected])).toEqual([['提交作品', false], ['核对成绩单', true]])
    expect(reviewAudience(r, r.tasks[0].evidenceIds)).toContain('报名者')
  })
  it.each(['全体同学均须参加入围答辩，时间为4月18日14点。', '请于4月18日14点参加入围答辩。',
    '4月18日14点在礼堂参加面试。', '4月18日14点举行安全培训。'])(
    'preserves an explicit invitation or ordinary event in %s', source => {
      const r = recognize(source)
      expect(r.events.map(e => e.selected)).toEqual([true])
      expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-18T14:00:00+08:00'])
      expect(reviewAudience(r, r.events[0].evidenceIds)).toBeUndefined()
    },
  )
  it.each(['4月18日14点公布入围答辩名单。', '报名者名单于4月18日公布。', '学校将于4月18日公布入围名单。', '入围者无需参加答辩。'])(
    'does not invent attendance or registration for %s', source => {
      const r = recognize(source)
      expect([...r.tasks, ...r.events]).toHaveLength(0)
    },
  )
  it.each(['上传报名者名单', '提交入围陈述材料', '核对入围名单'])('preserves %s as a document task', title => {
    const r = recognize('请于4月18日14点前' + title + '。')
    expect(r.events).toHaveLength(0)
    expect(r.tasks.map(t => [t.title, t.selected])).toEqual([[title, true]])
  })
  it.each(['全体同学均须参加', '须全体同学参加', '所有学生都要出席'])(
    'keeps a trailing attendance instruction with the event: %s', duty => {
      const r = recognize('入围答辩4月18日14点在礼堂举行，' + duty + '。')
      expect(r.events).toHaveLength(1)
      expect(r.events[0].selected).toBe(true)
      expect(r.events[0].description).toContain(duty)
    },
  )
  it.each(['入围答辩说明会', '晋级面试培训', '入围陈述讲座'])(
    'preserves the full event category of %s', title => {
      const r = recognize(title + '定于4月18日14点。')
      expect(r.events.map(e => [e.title, e.selected])).toEqual([[title, true]])
    },
  )
  it('does not broaden the audience of an explicit restriction', () => {
    const r = recognize('仅限入围团队参加入围答辩，时间为4月18日14点，全体同学均须参加。')
    expect(r.events.map(e => e.selected)).toEqual([false])
  })
  it('keeps the restricted role of a list scoped to its two entries', () => {
    const r = recognize('报名者：\n1、4月8日前提交作品。\n2、4月18日14点参加入围答辩。\n其他同学请于4月9日前上传简历。')
    expect(r.tasks.map(t => [t.title, t.selected])).toEqual([['提交作品', false], ['上传简历', true]])
    expect(r.events.map(e => e.selected)).toEqual([false])
    expect(reviewAudience(r, r.events[0].evidenceIds)).toContain('报名者')
  })
  it.each(['限报名者', '仅限报名者', '只限报名者'])('applies a trailing restriction %s to just the event', role => {
    const r = recognize('4月18日14点参加入围答辩，' + role + '。4月19日参加班会。')
    expect(r.events.map(e => e.selected)).toEqual([false, true])
    expect(reviewAudience(r, r.events[0].evidenceIds)).toContain(role)
  })
})
