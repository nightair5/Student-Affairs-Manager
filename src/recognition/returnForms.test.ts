import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewFacts'
import { isRecognitionResult } from './schema'

function read(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名交件通知', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(e => content.includes(e.quote))).toBe(true)
  return { ...result, tasks: tasksOf(result) }
}

describe('交件动词与材料名称的边界', () => {
  for (const verb of ['交回', '交付', '补交']) {
    it.each(['评审表', '回执单', '回访记录', '付款凭证'])('保留完整动作 ' + verb + ' %s', file => {
      for (const prefix of ['', '填写并']) {
        const r = read('请于4月10日17点前' + prefix + verb + file + '至教务处。')
        expect(r.tasks).toMatchObject([{ title: prefix + verb + file, actionVerb: prefix + verb, actionObject: file, selected: true }])
        expect(r.materials).toMatchObject([{ name: file, submissionChannel: '教务处', relatedTaskTempIds: [r.tasks[0].tempId] }])
        expect(r.timePoints).toMatchObject([{ type: 'submission_deadline', normalizedValue: '2026-04-10T17:00:00+08:00',
          relatedMaterialTempIds: [r.materials[0].tempId] }])
      }
    })
    it.each(['请于4月7日前填写评审表，4月10日前', '请于4月7日前填写评审表，4月10日前' + verb + '评审表',
      '请于4月7日前填写，4月10日前' + verb + '评审表'])('两个明确截止 ' + verb + ' %s', text => {
      const r = read((text.endsWith('前') ? text + verb : text) + '。评审表须附成绩单。')
      expect(r.tasks).toMatchObject([
        { title: '填写评审表', actionObject: '评审表', selected: true },
        { title: verb + '评审表', actionObject: '评审表', dependencyTempIds: [r.tasks[0].tempId], selected: true },
      ])
      expect(r.timePoints.map(p => [p.type, p.normalizedValue])).toEqual([
        ['task_deadline', '2026-04-07'], ['submission_deadline', '2026-04-10'],
      ])
      expect(r.materials.at(-1)).toMatchObject({ name: '成绩单', relatedTaskTempIds: [r.tasks[1].tempId] })
    })
    it.each(['不必', '暂不', '无需', '请勿', '已', '老师统一', '请问是否'])('不误派 ' + verb + ' %s', prefix => {
      const r = read(prefix + verb + '登记表。')
      expect(r.tasks.some(t => t.selected)).toBe(false)
    })
    it('撤回只影响后续的 ' + verb, () => {
      const r = read('请于4月7日前填写评审表，4月10日前' + verb + '，无需' + verb + '。')
      expect(r.tasks).toMatchObject([{ title: '填写评审表', selected: true }, { title: verb + '评审表', selected: false }])
      expect(r.timePoints.map(p => p.selected)).toEqual([true, false])
      expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(true)
    })
  }
  it.each(['回执单', '回执表', '回执', '回访记录', '回访问卷', '付款凭证', '付款记录'])('不吞掉材料首字 %s', name => {
    const r = read('请于4月10日前交' + name + '。')
    expect(r.tasks).toMatchObject([{ actionVerb: '交', actionObject: name }])
    expect(r.materials).toMatchObject([{ name }])
    expect(r.timePoints[0].type).toBe('submission_deadline')
  })
  it.each(['执勤表', '访谈记录', '评审表'])('交回后面的对象是 %s', name => {
    const r = read('请于4月10日前交回' + name + '。')
    expect(r.tasks).toMatchObject([{ actionVerb: '交回', actionObject: name }])
    expect(r.materials).toMatchObject([{ name }])
  })
  it.each(['将回执单交回', '把回执单交回', '回执单须交回'])('保留前置对象 %s', clause => {
    const r = read('请于4月10日前' + clause + '。')
    expect(r.tasks).toMatchObject([{ actionVerb: '交回', actionObject: '回执单' }])
    expect(r.materials).toMatchObject([{ name: '回执单' }])
    expect(r.timePoints[0].type).toBe('submission_deadline')
  })
  it.each(['未交回报名表', '未交报名表', '未交回执单'])('限定对象补交 %s', prefix => {
    const r = read(prefix + '的同学请于4月10日前补交。')
    const name = prefix.endsWith('报名表') ? '报名表' : '回执单'
    expect(r.tasks).toMatchObject([{ actionVerb: '补交', actionObject: name, selected: false }])
    expect(r.materials).toMatchObject([{ name, selected: false }])
  })
})
