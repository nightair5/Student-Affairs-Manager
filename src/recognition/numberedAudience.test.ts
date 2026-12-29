import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { reviewAudience } from './reviewAudience'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function read(content: string) {
  const result = buildLocalRecognition({ content, sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai', projects: [] })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(ref => content.includes(ref.quote))).toBe(true)
  const items = [...tasksOf(result), ...result.events]
  const choices = items.map(t => [t.title, t.selected])
  const prompts = items.map(t => reviewAudience(result, t.evidenceIds))
  const quotes = items.map(t => result.evidence.filter(e => t.evidenceIds.includes(e.id)).map(e => e.quote))
  return { ...result, choices, prompts, quotes }
}

describe('numbered audience clauses', () => {
  it.each(['1．', '1. ', '1、', '1)', '1）', '（1）', '(1)', '（一）', '(二)', '三、', '四．', '一.',
    '１．', '（１）', '１、', '①', '- ', '* ', '• ', '● ', '▪ ', '◦ '])(
    'keeps eligibility, attachment selection and verbatim evidence under %s', prefix => {
      const phrase = '入围团队请提交报名表'
      const result = read(prefix + phrase + '。')
      expect(result.choices).toEqual([['提交报名表', false]])
      expect(result.choices).toEqual(read(phrase + '。').choices)
      expect(result.materials.map(m => [m.name, m.selected])).toEqual([['报名表', false]])
      expect(result.prompts[0]).toContain('入围团队')
      expect(result.quotes[0]).toContain(prefix + phrase)
    },
  )
  it.each(['若入围，请上传海报', '如已提交报告，请上传凭证', '未报名者请填写回执表',
    '学院要求入围团队请提交申请表', '入围团队，请上传海报', '仅限入围者，请提交作品', '入围团队请于4月8日14点参加答辩',
    '经学院批准后请于4月8日前提交报告', '收到确认通知后，请上传凭证', '报名成功后请上传照片',
    '报名者请于4月8日前上传授权书', '报名之后请提交确认表'])(
    'keeps the same task or event and time as the unnumbered request %s', phrase => {
      const plain = read(phrase + '。')
      const marked = read('1．' + phrase + '。')
      expect(plain.choices).toHaveLength(1)
      expect(plain.choices[0][1]).toBe(false)
      expect(marked.choices).toEqual(plain.choices)
      expect(marked.timePoints.map(p => p.normalizedValue)).toEqual(plain.timePoints.map(p => p.normalizedValue))
      expect(marked.prompts[0]).toBeTruthy()
    },
  )
  it.each(['。\n', '；\r\n', '，'])('limits a numbered role to its item across %j', separator => {
    const result = read('1．入围团队，请于4月8日17点提交报名表' + separator + '2．请于4月10日18点上传作品。')
    expect(result.choices).toEqual([['提交报名表', false], ['上传作品', true]])
    expect(result.prompts[0]).toContain('入围团队')
    expect(result.prompts[1]).toBeUndefined()
    expect(result.quotes[1].join('')).not.toContain('入围团队')
    expect(result.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-08T17:00:00+08:00', '2026-04-10T18:00:00+08:00'])
  })
  it('respects a list heading, item-specific actors, and a fresh paragraph', () => {
    const result = read('入围团队：\n（一）请上传介绍视频。\n（二）全体同学请提交回执单。\n（三）老师负责上传汇总表。\n（四）提交作品。\n\n（五）请核对个人信息。')
    expect(result.choices).toEqual([['上传介绍视频', false], ['提交回执单', true], ['提交作品', false], ['核对个人信息', true]])
    expect(result.quotes[0]).toContain('入围团队：')
    expect(result.quotes[2]).toContain('入围团队：')
    expect(result.quotes[1].join('')).not.toContain('入围团队')
    expect(result.quotes[3].join('')).not.toContain('入围团队')
  })
  it('keeps staff duties and negative statements out of the student list', () => {
    const result = read('１．指导教师负责于4月1日前上传评语表。\n二、组委会统一提交汇总表。\n● 仅限入围团队无需提交报告。\n'
      + '（四）全体同学不要提交初稿。\n⑤ 指导教师要求全体同学于4月3日前提交指导教师审核表。')
    expect(result.choices).toEqual([['提交指导教师审核表', true]])
    expect(result.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-03'])
    expect(result.materials.map(m => m.name)).toEqual(['指导教师审核表'])
  })
  it('keeps a local student request within a staff list and restores the staff role for the following row', () => {
    const result = read('组委会：\n● 上传汇总表。\n● 全体同学请上传作品。\n● 提交评审记录。\n请核对成绩单。')
    expect(result.choices).toEqual([['上传作品', true], ['核对成绩单', true]])
  })
  it('does not carry an unfinished submission condition into a distinct numbered item', () => {
    const separate = read('1．未提交报名表的同学，2．请上传作品。')
    expect(separate.choices).toEqual([['上传作品', true]])
    expect(separate.quotes[0]).toEqual(['2．请上传作品'])
    const together = read('1．未提交报名表的同学，请于4月8日前补交。')
    expect(together.choices).toEqual([['补交报名表', false]])
    expect(together.prompts[0]).toContain('未提交报名表的同学')
  })
  it('ends a restricted list at a numbered new topic', () => {
    const result = read('入围团队：\n1．上传海报。\n2．其他事项：请提交回执单。\n3．核对成绩单。')
    expect(result.choices).toEqual([['上传海报', false], ['提交回执单', true], ['核对成绩单', true]])
    expect(result.prompts.slice(1).every(prompt => !prompt)).toBe(true)
  })
  it('does not carry an explicitly assigned teacher duty over to students', () => {
    const result = read('1．指导老师，负责上传汇总表。\n2．请上传海报。')
    expect(result.choices).toEqual([['上传海报', true]])
  })
  it.each(['普通学生', '其他学生', '其余同学'])('prefers the new student subject %s over the previous heading', students => {
    const result = read('入围团队：\n1．提交报名表。\n2．' + students + '请上传回执单。')
    expect(result.choices).toEqual([['提交报名表', false], ['上传回执单', true]])
    expect(result.quotes[1].join('')).not.toContain('入围团队')
  })
  it('does not truncate the condition to create a registration stage', () => {
    const source = '（一）报名成功后请提交申请表。\n（二）报名者请上传授权书。'
    const result = read(source)
    expect(result.choices).toEqual([['提交申请表', false], ['上传授权书', false]])
    expect(result.quotes[0]).toContain('（一）报名成功后请提交申请表')
    expect(result.quotes[1]).toContain('（二）报名者请上传授权书')
    expect(result.evidence.some(e => e.field === 'milestone' && e.quote === '报名')).toBe(false)
  })
  it.each([['（一）', '（二）', '1．', '2．'], ['一、', '二、', '①', '②'], ['1．', '2．', '（1）', '（2）']])(
    'keeps a numbered heading on the nested list but stops at a sibling %s', (first, second, child, next) => {
      const result = read(first + '入围团队：\n' + child + '请提交报名表。\n' + next + '请上传作品。\n' + second + '请核对成绩单。')
      expect(result.choices).toEqual([['提交报名表', false], ['上传作品', false], ['核对成绩单', true]])
      expect(result.prompts.slice(0, 2).every(p => p?.includes('入围团队'))).toBe(true)
      expect(result.quotes[1]).toContain(first + '入围团队：')
      expect(result.quotes[2].join('')).not.toContain('入围团队')
    },
  )
  it.each(['1．指导老师：\n请上传汇总表。\n2．请核对成绩单。', '一、指导老师：\n1. 上传汇总表。\n2. 提交评审记录。\n二、请核对成绩单。'])(
    'respects a teacher heading even when the heading has its own number %s', source => {
      expect(read(source).choices).toEqual([['核对成绩单', true]])
    },
  )
  it('keeps the first unnumbered line of a numbered condition and stops at a blank', () => {
    const r = read('1．入围团队：\n请上传作品。\n2．请核对成绩单。\n3．指导老师：\n\n请上传申请表。')
    expect(r.choices).toEqual([['上传作品', false], ['核对成绩单', true], ['上传申请表', true]])
  })

  it.each(['入围团队：', '1．入围团队：', '（一）仅限入围学生：'])('preserves the audience of plain lines beneath %s', header => {
    const r = read(header + '\n请于4月7日18点前上传作品。\n提交授权书。\n\n请核对成绩单。')
    expect(r.choices).toEqual([['上传作品', false], ['提交授权书', false], ['核对成绩单', true]])
    expect(r.quotes[1]).toContain(header)
  })
  it('does not assign unnumbered staff instructions to the next student', () => {
    const r = read('指导老师：\n请上传汇总表。\n提交评审记录。\n全体同学：\n请上传申请表。')
    expect(r.choices).toEqual([['上传申请表', true]])
  })
  it('ends a plain restricted section at an explicit class-wide request', () => {
    const r = read('入围团队：\n提交报名表。\n全体同学请上传申请表。\n请核对成绩单。')
    expect(r.choices).toEqual([['提交报名表', false], ['上传申请表', true], ['核对成绩单', true]])
  })
  it('does not apply a heading to another label or a plain line after a numbered list', () => {
    const r = read('入围团队：\n1．提交报名表。\n请核对成绩单。\n指导老师：\n其他事项：请上传申请表。')
    expect(r.choices).toEqual([['提交报名表', false], ['核对成绩单', true], ['上传申请表', true]])
  })
  it.each(['组委会统一', '指导教师负责', '指导教师统一', '全体指导老师', '指导老师', '由评委', '请指导教师'])(
    'keeps meetings assigned to %s off the student calendar', who => {
      const phrase = who + '4月8日14点参加面试。'
      for (const prefix of ['', '1．', '（二）', '③']) {
        const r = read(prefix + phrase + '\n请于4月10日18点前上传回执单。')
        expect(r.choices).toEqual([['上传回执单', true]])
        expect(r.timePoints.map(p => p.normalizedValue)).toEqual(['2026-04-10T18:00:00+08:00'])
      }
    },
  )
  it.each(['组委会请全体学生', '指导老师要求全体同学', '指导老师通知大家'])('retains the request when %s names students', who => {
    expect(read('（一）' + who + '4月8日14点参加面试。').choices).toEqual([['参加面试', true]])
  })
  it('keeps a genuine numbered stage heading', () => {
    const result = read('一、报名：请于4月8日17点前提交申请表。')
    expect(result.choices).toEqual([['提交申请表', true]])
    expect(result.quotes[0]).toContain('报名')
    expect(result.evidence.some(e => e.field === 'milestone' && e.quote === '报名')).toBe(true)
  })
  it('leaves numbering and audience words inside objects untouched', () => {
    const result = read('1．请上传入围团队名单。\n2．请提交第1组报名表。\n3．请核对指导教师意见表。')
    expect(result.choices).toEqual([['上传入围团队名单', true], ['提交第1组报名表', true], ['核对指导教师意见表', true]])
    expect(result.prompts.every(prompt => !prompt)).toBe(true)
  })
})
