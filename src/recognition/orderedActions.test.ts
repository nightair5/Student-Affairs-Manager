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

describe('短谓语和当天时刻', () => {
  it.each(['填好', '填写好', '填写', '填报', '填'])('先写表名时也可以%s并接具体时刻', word => {
    const title = word === '填报' ? word : '填写'
    for (const [join, stamp] of [['并', '17点'], ['，', '当天下午5点'], ['，并于', '当天下午五点']]) {
      const r = parse('请于4月7日9点前' + word + '报名表' + join + stamp + '前递交。')
      expect(r.titles).toEqual([title + '报名表', '递交报名表'])
      expect(r.timePoints[1]).toMatchObject({ rawText: stamp + '前', normalizedValue: '2026-04-07T17:00:00+08:00' })
    }
  })
  it('交接工作是独立的办理动作，接收函和交接单是材料', () => {
    const r = parse('请于4月7日9点前填好申请表并17点前交接工作。')
    expect(r.tasks).toMatchObject([{ title: '填写申请表' }, { title: '交接工作', actionVerb: '交接', actionObject: '工作' }])
    expect(r.timePoints.map(t => t.type)).toEqual(['task_deadline', 'task_deadline'])
    expect(parse('请于4月7日前交接收函。').materials.map(m => m.name)).toEqual(['接收函'])
    expect(parse('请提交交接单。').materials.map(m => m.name)).toEqual(['交接单'])
  })
  it.each(['请于4月7日9点前填好申请表并17点前交流想法。', '请于4月7日9点前填好申请表并17点前交接工作。',
    '请于4月7日9点前填好申请表并17点前不必提交。'])('不把其他词或否定读成交表 %s', content => {
    expect(parse(content).tasks.some(t => /^(?:提交|上交|交|上传)$/u.test(t.actionVerb) && t.selected)).toBe(false)
  })
})

describe('两步表单办理沿用同一组动作和日历依据', () => {
  for (const [word, fill] of [['填写', '填写'], ['填好', '填写'], ['填写好', '填写'], ['填报', '填报']]) {
    it.each(['提交', '上传', '上交', '递交', '报送', '交'])(word + '与%s的先后不依赖表名放在哪一步', verb => {
      for (const first of [true, false]) {
        const name = '选课申请表'
        const text = '请于4月7日前' + word + (first ? name : '') + '，4月20日前' + verb + (first ? '' : name)
        const r = parse(text + '。')
        expect(r.titles).toEqual([fill + name, verb + name])
        expect(r.tasks[1].dependencyTempIds).toEqual([r.tasks[0].tempId])
        expect(r.materials.map(m => m.name)).toEqual([name, name])
        expect(r.timePoints.map(p => [p.type, p.normalizedValue])).toEqual([
          ['task_deadline', '2026-04-07'], ['submission_deadline', '2026-04-20'],
        ])
        for (const [i, t] of r.tasks.entries()) {
          expect(t.selected).toBe(true)
          expect(r.timePoints[i]).toMatchObject({ selected: true, relatedTaskTempIds: [t.tempId],
            relatedMaterialTempIds: [r.materials[i].tempId] })
        }
      }
    })
    it.each(['班长负责', '无需', '请勿', '自愿', '不必'])(word + '与后续交件共用限制 %s', prefix => {
      for (const verb of ['上交', '提交', '递交']) {
        const r = parse(prefix + '于4月7日前' + word + '，4月20日前' + verb + '选课申请表。')
        expect(r.tasks.some(t => t.selected)).toBe(false)
        expect(r.materials.some(m => m.selected)).toBe(false)
      }
    })
  }
  it.each(['17点', '下午五点', '17:00', '同日17点', '当天下午5点', '次日17点'])('后一步用上文日期，原句仍可追溯 %s', later => {
    const text = '请于4月7日9点前填写，' + later + '前提交申请表'
    const r = parse(text + '。')
    expect(r.titles).toEqual(['填写申请表', '提交申请表'])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07T09:00:00+08:00',
      '2026-04-' + (later.startsWith('次日') ? '08' : '07') + 'T17:00:00+08:00'])
    const time = r.timePoints[1]
    expect(time).toMatchObject({ rawText: later + '前', selected: true, relatedTaskTempIds: [r.tasks[1].tempId] })
    expect(r.evidence.filter(e => time.evidenceIds.includes(e.id)).map(e => e.quote)).toContain(text)
  })
  it.each(['填写，凌晨1点前提交申请表', '填写申请表，凌晨1点前提交', '填写，并于1点前上传申请表'])('未明确哪一天就不倒排或擅自跨日 %s', phrase => {
    const r = parse('请于4月7日23点前' + phrase + '。')
    expect(r.tasks).toHaveLength(2)
    expect(r.tasks[1].dependencyTempIds).toEqual([r.tasks[0].tempId])
    expect(r.timePoints).toMatchObject([{ selected: true, normalizedValue: '2026-04-07T23:00:00+08:00' },
      { selected: false, needsConfirmation: true, normalizedValue: null }])
    expect(r.ambiguities.some(a => a.field === '日期核对')).toBe(true)
  })
  it.each(['填好，4月20日前交接资料', '填报，4月20日前交流心得', '填好，4月20日前上交成绩单',
    '填报，4月20日前提交申请表和报名表', '填写好；4月20日前上交登记表'])('不借给无关对象或谓语 %s', phrase => {
    expect(parse('请于4月7日前' + phrase + '。').tasks.some(t => /^填/u.test(t.actionVerb))).toBe(false)
  })
})

describe('填表与交件的时点和附件范围', () => {
  it.each(['报名表（PDF）', '报名表一式两份', '报名表（PDF或DOCX）', '报名表（PDF）一式两份'])('仅给提交动作记录交件规格 %s', file => {
    const r = parse('请于4月7日前填写，4月20日17点前提交' + file + '。')
    expect(r.titles).toEqual(['填写报名表', '提交' + file])
    expect(r.materials).toMatchObject([
      { name: '报名表', formatRequirements: [], quantity: null, submissionChannel: null },
      { name: '报名表', quantity: file.includes('两份') ? 2 : null,
        formatRequirements: file.includes('或') ? ['PDF', 'DOCX'] : file.includes('PDF') ? ['PDF'] : [] },
    ])
    expect(r.timePoints.map(t => [t.type, t.normalizedValue])).toEqual([
      ['task_deadline', '2026-04-07'], ['submission_deadline', '2026-04-20T17:00:00+08:00'],
    ])
    expect(r.tasks[1].dependencyTempIds).toEqual([r.tasks[0].tempId])
  })
  it.each(['以上均由班长负责', '以上无需学生操作', '以上由辅导员负责', '以上由任课教师负责'])('不把 %s 的范围丢在填写与交件之外', tail => {
    const r = parse('请于4月7日前填写，4月20日17点前提交报名表。' + tail + '。')
    expect(r.tasks.some(t => t.selected)).toBe(false)
    expect(r.materials.some(m => m.selected)).toBe(false)
    expect(r.timePoints.some(p => p.selected)).toBe(false)
    expect(r.ambiguities.some(a => a.field === '提交要求' && r.evidence.some(e => a.evidenceIds.includes(e.id) && e.quote.includes(tail)))).toBe(true)
  })
  it.each(['填写报名表', '填报志愿表', '填登记表'])('不要把 %s 的时点标为交件时间', phrase => {
    const r = parse('请于4月7日前' + phrase + '。')
    expect(r.timePoints).toMatchObject([{ type: 'task_deadline', normalizedValue: '2026-04-07' }])
  })
  it('已明确交件的完整动作保留提交类型', () => {
    const r = parse('请于4月7日前填写并提交报名表。')
    expect(r.timePoints).toMatchObject([{ type: 'submission_deadline', normalizedValue: '2026-04-07' }])
  })
  it('先给表名也分别标出办理和提交的类型', () => {
    const r = parse('请于4月7日前填写报名表，4月20日前提交。')
    expect(r.timePoints.map(t => t.type)).toEqual(['task_deadline', 'submission_deadline'])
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

describe('第二步才写明共用表单', () => {
  it.each([
    ['请于4月7日前填写，4月20日前提交报名表', '提交', '报名表'],
    ['请于4月7日前填写并于4月20日前提交报名表', '提交', '报名表'],
    ['请于4月7日前填写，并于4月20日前提交报名表', '提交', '报名表'],
    ['请于4月7日前填写并4月20日前上传申请表', '上传', '申请表'],
    ['请在4 月 7 日前填写, 在4 月 20 日前上传问卷', '上传', '问卷'],
  ])('两个截止分别归属，依赖和原文可核对 %s', (text, verb, name) => {
    const r = parse(text + '。')
    expect(r.titles).toEqual(['填写' + name, verb + name])
    expect(r.materials).toHaveLength(2)
    expect(r.timePoints).toHaveLength(2)
    expect(r.tasks[0].description).toBe(text)
    expect(r.tasks[1].dependencyTempIds).toEqual([r.tasks[0].tempId])
    r.tasks.forEach((t, i) => {
      const file = r.materials[i]
      const time = r.timePoints[i]
      expect(t).toMatchObject({ actionObject: name, inferenceLevel: 'explicit', selected: true,
        materialTempIds: [file.tempId], timePointTempIds: [time.tempId] })
      expect(file).toMatchObject({ name, relatedTaskTempIds: [t.tempId] })
      expect(time).toMatchObject({ normalizedValue: i ? '2026-04-20' : '2026-04-07',
        relatedTaskTempIds: [t.tempId], relatedMaterialTempIds: [file.tempId] })
      expect(time.rawText.replace(/\s/gu, '')).toEqual(i ? '4月20日前' : '4月7日前')
      for (const entity of [t, file, time]) {
        const quotes = r.evidence.filter(e => entity.evidenceIds.includes(e.id)).map(e => e.quote)
        expect(quotes).toContain(t.description)
      }
    })
  })

  it('同日明确时刻，提交地址只归第二项', () => {
    const r = parse('4月7日9点前填写，4月7日17点前提交报名表至教学平台。')
    expect(r.titles).toEqual(['填写报名表', '提交报名表'])
    expect(r.materials.map(m => m.submissionChannel)).toEqual([null, '教学平台'])
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07T09:00:00+08:00', '2026-04-07T17:00:00+08:00'])
  })
  it('别的动作不被插入的前一步占用', () => {
    const r = parse('请于4月7日前填写，4月20日前提交报名表。请于4月21日前提交报告。')
    expect(r.titles).toEqual(['填写报名表', '提交报名表', '提交报告'])
    expect(r.tasks[2].dependencyTempIds).toEqual([])
    expect(r.timePoints[2]).toMatchObject({ normalizedValue: '2026-04-21', relatedTaskTempIds: [r.tasks[2].tempId] })
  })
  it.each([
    '请勿于4月7日前填写并于4月20日前提交报名表。',
    '无需于4月7日前填写，4月20日前提交报名表。',
    '不必于4月7日前填写，并于4月20日前上传申请表。',
    '班长负责于4月7日前填写，并于4月20日前提交报名表。',
    '请于4月7日前填写，4月20日前由班长提交报名表。',
    '可自愿于4月7日前填写，4月20日前上传申请表。',
    '请确认是否于4月7日前填写并于4月20日前提交报名表。',
    '如入选，请于4月7日前填写，4月20日前提交报名表。',
    '请于4月7日前填写并于4月20日前提交报名表？',
    '请于4月7日前填写，4月20日前提交报名表，报名表可不交。',
    '请于4月7日前填写，4月20日前提交报名表。以上由班长负责。',
    '请于4月7日前填写，4月20日前提交报名表。以上时间暂定。',
  ])('疑问、条件、否定或他人办理不预选 %s', source => {
    const r = parse(source)
    expect(r.tasks.filter(t => t.selected && /^(?:填写|提交|上传)$/u.test(t.actionVerb))).toEqual([])
    expect(r.materials.filter(m => m.selected && m.name === '报名表')).toEqual([])
  })
  it.each([
    '请于4月7日前填写，4月20日前提交报名表和申请表。',
    '请于4月7日前填写，4月20日前提交成绩单。',
    '请于4月7日前填写，4月20日前提交报告。',
    '请于4月7日前填写，4月3日前提交报名表。',
    '请于4月7日前填写，4月7日前提交报名表。',
    '请于4月7日前填写。4月20日前提交报名表。',
    '请于4月7日前填写；4月20日前提交报名表。',
    '请于4月31日前填写，5月1日前提交报名表。',
    '请暂定于4月7日前填写，4月20日前提交报名表。',
    '请于4月7日前填写，4月20日前提交报名表，顺延一天。',
    '请勿于4月7日前填写，请于4月20日前提交报名表。',
    '请于4月7日前填写，4月20日前提交报名表，照片不必交。',
    '请于4月7日前填写，4月20日前提交报名表，取消会议。',
  ])('歧义或独立交件不反向推断，保留原交件 %s', text => {
    const r = parse(text)
    expect(r.tasks).toHaveLength(1)
    expect(r.tasks[0]).toMatchObject({ actionVerb: '提交', selected: true, dependencyTempIds: [] })
    expect(r.timePoints).toHaveLength(1)
  })
})
