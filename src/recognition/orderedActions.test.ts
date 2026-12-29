import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function parse(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名办理说明', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(e => content.includes(e.quote))).toBe(true)
  const tasks = tasksOf(result)
  return { ...result, tasks, titles: tasks.map(t => t.title) }
}

describe('ordered instructions and prerequisite results', () => {
  it.each([
    ['先填写报名表再上传成绩单。', '填写报名表', '上传成绩单'],
    ['请先提交申请表，再领取证书。', '提交申请表', '领取证书'],
    ['填写申请表后上传扫描件。', '填写申请表', '上传扫描件'],
    ['请于3月15日提交申请表后于3月20日领取证书。', '提交申请表', '领取证书'],
    ['先于3月15日填写问卷，然后于3月18日交报告。', '填写问卷', '交报告'],
    ['请先上传摘要再提交论文。', '上传摘要', '提交论文'],
  ])('links two complete instructions with separate evidence in %s', (source, a, b) => {
    const result = parse(source)
    expect(result.titles).toEqual([a, b])
    const [first, second] = result.tasks
    expect(second.dependencyTempIds).toEqual([first.tempId])
    expect(first.dependencyTempIds).toEqual([])
    expect(second.description).toBe(source.slice(0, -1))
    expect(result.tasks.map(t => t.selected)).toEqual([true, true])
    expect(result.materials.every(m => m.relatedTaskTempIds.length === 1)).toBe(true)
  })
  it('does not move the second date to the first step, nor the first date to a later undated step', () => {
    const result = parse('请于3月15日提交申请表后于3月20日领取证书。')
    expect(result.timePoints.map(p => [p.normalizedValue, p.relatedTaskTempIds])).toEqual([
      ['2026-03-15', ['task-1']], ['2026-03-20', ['task-2']],
    ])
    const secondOnly = parse('先提交申请表后于3月20日领取证书。')
    expect(secondOnly.timePoints.map(t => t.relatedTaskTempIds)).toEqual([['task-2']])
    const firstOnly = parse('请于3月15日填写报名表后上传成绩单。')
    expect(firstOnly.timePoints.map(t => t.relatedTaskTempIds)).toEqual([['task-1']])
  })
  it('retains the order through three steps without creating a third task level', () => {
    const r = parse('先下载申请表再填写申请表后上传扫描件。')
    expect(r.titles).toEqual(['下载申请表', '填写申请表', '上传扫描件'])
    expect(r.tasks.map(t => t.dependencyTempIds)).toEqual([[], ['task-1'], ['task-2']])
    expect(r.tasks.every(t => !t.parentTempId)).toBe(true)
  })
  it.each([
    '审核通过后再领取证书。', '学院审核通过后，请于3月20日领取证书。', '收到录取通知后再领取证书。',
    '待复审通过后，请领取证书。', '经学院批准后再领取证书。', '收到回复后，领取证书。',
  ])('requires eligibility review instead of assigning the outcome in %s', source => {
    const result = parse(source)
    expect(result.titles).toEqual(['领取证书'])
    expect(result.tasks[0].selected).toBe(false)
    expect(result.tasks[0].description).toBe(source.slice(0, -1))
  })
  it('separates a previous deadline from a contingent follow-up', () => {
    const r = parse('请于3月20日17点前提交申请表，审核通过后再领取证书。')
    expect(r.titles).toEqual(['提交申请表', '领取证书'])
    expect(r.tasks.map(t => t.selected)).toEqual([true, false])
    expect(r.tasks[1].timePointTempIds).toEqual([])
    expect(r.tasks[1].dependencyTempIds).toEqual([])
  })
  it('keeps meeting context through an explicit packing reminder', () => {
    const r = parse('3月15日参加说明会，记得带签到表，会上说明工作进展。')
    expect(r.titles).toEqual(['带签到表', '说明工作进展'])
    expect(r.materials.map(m => m.name)).toEqual(['签到表'])
    expect(r.events).toHaveLength(1)
  })
  it('keeps an explicit delivery out of an approval clause', () => {
    const r = parse('资料审核通过后请于4月8日前提交申请表。')
    expect(r.titles).toEqual(['提交申请表'])
    expect(r.tasks[0].selected).toBe(false)
    expect(r.timePoints[0]?.normalizedValue).toBe('2026-04-08')
  })
  it('preserves the intended object after a form-filling prerequisite', () => {
    const r = parse('请先下载申请表，填写完成后提交申请表。')
    expect(r.titles).toEqual(['下载申请表', '提交申请表'])
    expect(r.tasks[1].description).toContain('填写完成后')
    expect(r.materials.every(m => m.name === '申请表')).toBe(true)
  })
  it('treats a preceding milestone as context, not the action', () => {
    const r = parse('报名前请先联系导师，收到回复后再提交报名表。')
    expect(r.titles).toEqual(['联系导师', '提交报名表'])
    expect(r.tasks.map(t => t.selected)).toEqual([true, false])
  })
  it('keeps the document name separate from the availability of a progress query', () => {
    const r = parse('提交申请表后即可查询审核进度。')
    expect(r.titles).toEqual(['提交申请表'])
    expect(r.tasks[0].selected).toBe(false)
    expect(r.materials.map(m => m.name)).toEqual(['申请表'])
  })
  it('does not convert a registration condition into a new registration', () => {
    const r = parse('报名后请于4月10日参加交流会。')
    expect(r.titles).toEqual([])
    expect(r.events).toMatchObject([{ title: '参加交流会', selected: false }])
  })
  it.each(['摘要', '会议纪要', '使用须知', '课程提要', '研究纲要'])('keeps the object intact in %s', name => {
    const r = parse('请于3月20日前上传' + name + '。')
    expect(r.titles).toEqual(['上传' + name])
  })
  it.each([
    ['请提交申请表和成绩单。', ['提交申请表和成绩单']],
    ['请上传售后服务报告。', ['上传售后服务报告']],
    ['请提交考后总结。', ['提交考后总结']],
    ['请上传报名表，领取证书。', ['上传报名表', '领取证书']],
    ['请提交申请表并上传成绩单。', ['提交申请表', '上传成绩单']],
    ['请确认已提交的申请表。', ['确认已提交的申请表']],
    ['请先提交申请表。再领取证书。', ['提交申请表', '领取证书']],
  ] as const)('does not fabricate ordering for %s', (source, titles) => {
    const r = parse(source)
    expect(r.titles).toEqual(titles)
    expect(r.tasks.every(t => !t.dependencyTempIds.length)).toBe(true)
  })
})

describe('表单共用谓语的写法和修饰范围', () => {
  for (const [word, normalized] of [['填好', '填写'], ['填写好', '填写'], ['填报', '填报'], ['填写', '填写']]) {
    it.each(['提交', '上传', '上交', '交', '递交', '报送'])('保留期限、否定与提问 ' + word + '并%s', verb => {
      const phrase = word + '并' + verb + '登记表'
      const r = parse('请于4月7日17点前' + phrase + '。')
      expect(r.tasks).toMatchObject([{ title: normalized + '并' + verb + '登记表', selected: true }])
      expect(r.materials).toMatchObject([{ name: '登记表', selected: true }])
      expect(r.timePoints).toMatchObject([{ normalizedValue: '2026-04-07T17:00:00+08:00', selected: true }])
      for (const lead of ['无需', '已', '请勿', '班长负责', '可自愿', '不允许', '是否需要']) {
        const denied = parse(lead + phrase + '。')
        expect(denied.tasks.some(t => t.selected), lead).toBe(false)
        expect(denied.materials.some(m => m.selected), lead).toBe(false)
      }
    })
  }
  it.each(['并于', '并在', '，并于', '，并在'])('夹在逗号和日期之间的连接词不阻断交件 %s', join => {
    const r = parse('请于4月7日前填写报名表' + join + '4月20日17点前提交。')
    expect(r.titles).toEqual(['填写报名表', '提交报名表'])
    expect(r.tasks[1].dependencyTempIds).toEqual([r.tasks[0].tempId])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07', '2026-04-20T17:00:00+08:00'])
  })
  it.each(['报名表必须在4月7日前填写并提交', '登记表请于4月7日前填写并提交'])('同一句的表单也可以前置 %s', text => {
    const r = parse(text + '。')
    expect(r.titles).toEqual(['填写并提交' + text.slice(0, 3)])
    expect(r.materials.map(m => m.name)).toEqual([text.slice(0, 3)])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07'])
  })
})

describe('填写与交件共用一个明确表单', () => {
  for (const verb of ['提交', '上传']) {
    const combined = '填写并' + verb
    it.each([
      '请于4月7日前填写并' + verb + '报名表',
      '请于4月7日前填写报名表并' + verb,
      '请于4月7日前填写报名表并' + verb + '报名表',
      '请于4月7日前填写报名表，4月7日前' + verb,
    ])('同一个截止保留两项操作、表单及原文 %s', text => {
      const r = parse(text + '。')
      expect(r.tasks).toMatchObject([{ title: combined + '报名表', actionVerb: combined, actionObject: '报名表',
        description: text, selected: true, inferenceLevel: 'explicit' }])
      const [task] = r.tasks
      expect(r.materials).toMatchObject([{ name: '报名表', relatedTaskTempIds: [task.tempId], selected: true }])
      expect(r.timePoints).toMatchObject([{ normalizedValue: '2026-04-07', rawText: '4月7日前',
        relatedTaskTempIds: [task.tempId], relatedMaterialTempIds: [r.materials[0].tempId] }])
      for (const entity of [task, r.materials[0], r.timePoints[0]]) {
        expect(r.evidence.filter(e => entity.evidenceIds.includes(e.id)).map(e => e.quote)).toContain(text)
      }
    })
    it.each(['无需', '请勿', '不必', '班长负责', '已', '可不', '不允许'])('不把被否定、已办或他人负责的动作截为独立交件 %s' + combined, prefix => {
      const r = parse(prefix + combined + '报名表。')
      expect(r.tasks).toEqual([])
      expect(r.materials).toEqual([])
      expect(r.timePoints).toEqual([])
    })
    it.each(['可自愿', '如入选，请于4月7日前'])('保留可选或条件，不预选 %s' + combined, prefix => {
      const r = parse(prefix + combined + '报名表。')
      expect(r.tasks).toMatchObject([{ title: combined + '报名表', selected: false }])
      expect(r.materials).toMatchObject([{ name: '报名表', selected: false }])
    })
    it.each(['，', '并于', '并', '，再于', '后于'])('另有截止则分两步 %s' + verb, join => {
      const head = '请于4月7日前填写报名表'
      const text = head + join + '4月20日前' + verb
      const r = parse(text + '。')
      expect(r.titles).toEqual(['填写报名表', verb + '报名表'])
      const [fill, send] = r.tasks
      expect(fill.description).toBe(head)
      expect(send.description).toBe(text)
      expect(send.dependencyTempIds).toEqual([fill.tempId])
      expect(r.timePoints).toHaveLength(2)
      r.tasks.forEach((task, i) => {
        expect(task).toMatchObject({ selected: true, actionObject: '报名表', inferenceLevel: 'explicit' })
        expect(r.timePoints[i]).toMatchObject({ normalizedValue: i ? '2026-04-20' : '2026-04-07',
          relatedTaskTempIds: [task.tempId], relatedMaterialTempIds: task.materialTempIds })
        expect(r.materials.filter(m => task.materialTempIds.includes(m.tempId))).toMatchObject([
          { name: '报名表', relatedTaskTempIds: [task.tempId] },
        ])
        expect(r.evidence.filter(e => r.timePoints[i].evidenceIds.includes(e.id)).map(e => e.quote)).toContain(task.description)
      })
    })
  }
  it.each(['请填写并提交申请表至教学平台', '请填写申请表并提交至教学平台'])('保留同句交件渠道 %s', line => {
    const r = parse(line + '。')
    expect(r.titles).toEqual(['填写并提交申请表'])
    expect(r.materials).toMatchObject([{ name: '申请表', submissionChannel: '教学平台' }])
    expect(r.timePoints).toEqual([])
  })
  it.each(['请填写并提交申请表', '请填写申请表并提交'])('后置格式标注仍能定位组合交件 %s', line => {
    const r = parse(line + '，申请表（PDF）截止4月10日。')
    expect(r.titles).toEqual(['填写并提交申请表'])
    expect(r.materials).toMatchObject([{ name: '申请表', formatRequirements: ['PDF'] }])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-10'])
  })
  it.each(['请填写并提交', '请于4月7日前填写并提交至教学平台', '填写并提交申请表由学院负责'])('没有对象不把平台当成表单 %s', line => {
    expect(parse(line + '。').tasks).toEqual([])
  })
  it('双重否定保留原本的义务', () => {
    const r = parse('不得不填写并提交申请表。')
    expect(r.tasks).toMatchObject([{ title: '填写并提交申请表', selected: true }])
  })
  it('先填写、后提交且只有填写日期时不移动原截止', () => {
    const r = parse('请于4月7日前填写报名表后提交。')
    expect(r.titles).toEqual(['填写报名表', '提交报名表'])
    expect(r.tasks[1].timePointTempIds).toEqual([])
    expect(r.timePoints.map(t => t.relatedTaskTempIds)).toEqual([[r.tasks[0].tempId]])
  })
  it('交件地点只给实际提交的一步', () => {
    const r = parse('请于4月7日前填写报名表，4月20日前提交至教学平台。')
    expect(r.titles).toEqual(['填写报名表', '提交报名表'])
    expect(r.materials.map(m => m.submissionChannel)).toEqual([null, '教学平台'])
  })
  it('组合动作保留更正后的单一截止', () => {
    const r = parse('请于4月7日前填写并提交报名表，截止顺延一天。')
    expect(r.titles).toEqual(['填写并提交报名表'])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-08'])
  })
  it('单独写在提交前的日期不分给填写', () => {
    const r = parse('请填写登记表，4月10日17点前提交。')
    expect(r.titles).toEqual(['填写登记表', '提交登记表'])
    expect(r.tasks[0].timePointTempIds).toEqual([])
    expect(r.timePoints).toMatchObject([{ normalizedValue: '2026-04-10T17:00:00+08:00', relatedTaskTempIds: [r.tasks[1].tempId] }])
  })
  it.each(['请填写报名表。', '请于4月7日前填写报名表，4月20日前不必提交。', '请填写报名表，请勿上传。'])('不从填写推断交件 %s', line => {
    expect(parse(line).titles).toEqual(['填写报名表'])
  })
  it('另一项有自己的对象时不借表单', () => {
    const r = parse('请于4月7日前填写报名表并提交成绩单。')
    expect(r.titles).toEqual(['填写报名表', '提交成绩单'])
    expect(r.materials.map(m => m.name)).toEqual(['报名表', '成绩单'])
  })
  it.each(['请填写报名表和申请表，4月20日前提交。', '请填写报名表。4月20日前提交。', '请填写报名表，若通过审核再提交。',
    '请确认是否填写并提交报名表。', '请于4月7日前填写并提交报名表？'])('不跨对象、句子或条件外推 %s', text => {
    const r = parse(text)
    expect(r.tasks.filter(t => t.selected && /^(?:填写并)?(?:提交|上传)/u.test(t.actionVerb))).toEqual([])
  })
})
