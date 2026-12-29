import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { isRecognitionResult } from './schema'

function recognize(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '手动粘贴消息',
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai', projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  for (const reference of result.evidence) expect(content).toContain(reference.quotedText ?? reference.quote)
  const tasks = [...result.standaloneTasks, ...result.milestones.flatMap(stage => stage.tasks)]
  return { ...result, tasks }
}

const notice = '请于 4 月 8 日 17 点前提交报名表。使用校外数据的同学还要随表附授权书。答辩由 4 月 10 日改至 4 月 12 日 14 点，学院将在会后统一审核。'

describe('local recognition preserves obligation and date scope', () => {
  it.each([notice, notice.replaceAll(' ', ''), notice.replaceAll('。', '\n').replace('由', '从').replace('改至', '调整为')])('binds attachments and only the active event date in %s', (text) => {
    const result = recognize(text)
    expect(result.tasks.map(task => task.title)).toEqual(['提交报名表'])
    expect(result.tasks[0].selected).toBe(true)
    const attachment = result.materials.find(material => material.name === '授权书')
    expect(attachment).toMatchObject({ required: false, selected: false, relatedTaskTempIds: [result.tasks[0].tempId] })
    expect(result.tasks[0].description).toContain('使用校外数据')
    expect(result.tasks[0].materialTempIds).toContain(attachment?.tempId)
    expect(result.events).toHaveLength(1)
    expect(result.events[0]).toMatchObject({ title: '答辩', selected: true })
    expect(result.timePoints).toHaveLength(2)
    expect(result.timePoints.find(point => point.tempId === result.events[0].startTimePointTempId)?.normalizedValue).toMatch(/^2026-04-12T14:00/)
    expect(result.timePoints.find(point => point.relatedTaskTempIds.includes(result.tasks[0].tempId))?.normalizedValue).toMatch(/^2026-04-08T17:00/)
  })

  it('keeps a separately timed conditional submission visible and unchecked', () => {
    const result = recognize(notice.replace('随表附', '另于 4 月 9 日 12 点前上传'))
    expect(result.tasks).toHaveLength(2)
    const extra = result.tasks.find(task => task.actionObject === '授权书')
    expect(extra).toMatchObject({ actionVerb: '上传', selected: false })
    expect(extra?.description).toContain('使用校外数据')
    expect(result.timePoints.find(point => point.tempId === extra?.timePointTempIds[0])?.normalizedValue).toMatch(/^2026-04-09T12:00/)
    expect(result.materials.find(m => m.name === '授权书')?.relatedTaskTempIds).toEqual([extra?.tempId])
  })

  it('distinguishes the action from a verb or event embedded in its object', () => {
    const result = recognize('5月3日15:00上传答辩材料；5月6日10:00参加答辩。请回复是否参加。')
    expect(result.tasks.map(task => task.title)).toEqual(['上传答辩材料', '回复是否参加'])
    expect(result.events.map(event => event.title)).toEqual(['参加答辩'])
    expect(result.timePoints.map(point => point.type)).toEqual(['submission_deadline', 'event_start'])
  })

  it.each(['学院将在5月3日审核材料，学生无需提交。', '原定于6月12日的面试取消。', '名单仅供参考，附件无需上传。', '请勿上传任何个人资料。'])('does not assign cancelled, forbidden or third-party work in %s', (text) => {
    const result = recognize(text)
    expect([result.tasks, result.events, result.timePoints, result.materials]).toEqual([[], [], [], []])
    expect(result.sourceSummary.requiresAction).toBe(false)
  })

  it('keeps an adjacent obligation even when a separate clause needs no action', () => {
    const result = recognize('历史名单仅供参考。若入围，请在6月2日16:00前上传成绩单。请于6月5日前提交报告。')
    expect(result.tasks.map(t => [t.title, t.selected])).toEqual([['上传成绩单', false], ['提交报告', true]])
    expect(result.tasks[0].description).toContain('若入围')
    expect(result.timePoints[1]).toMatchObject({ normalizedValue: '2026-06-05', precision: 'date_only', isAllDay: true })
  })

  it('does not turn a missing date into a fixed one-week deadline', () => {
    const result = recognize('请提交实验报告。')
    expect(result.tasks[0].title).toBe('提交实验报告')
    expect(result.timePoints).toEqual([])
    expect(result.materials.map(m => m.name)).toEqual(['实验报告'])
  })

  it('keeps a corrected date attached to its own submission, with an independent next deadline', () => {
    const result = recognize('初稿提交截止由6月1日调整至6月3日15:00；请在6月8日前提交终稿。')
    expect(result.tasks.map(t => t.title)).toEqual(['提交初稿', '提交终稿'])
    expect(result.timePoints.map(t => t.normalizedValue?.slice(0, 16))).toEqual(['2026-06-03T15:00', '2026-06-08'])
    expect(result.evidence.some(e => e.quote.includes('6月1日'))).toBe(true)
  })

  it.each([
    ['请在5月10日前完成入学申请。', '完成入学申请'],
    ['请在5月10日前携带已签字的同意书。', '携带已签字的同意书'],
    ['5月10日前找班主任签字。', '找班主任签字'],
    ['申请材料为个人陈述、证明信。5月10日前提交。', '提交个人陈述、证明信'],
    ['6月1日前提交报告，报告需要盖章。', '提交报告'],
  ])('retains the action and object in %s', (text, title) => {
    const result = recognize(text)
    expect(result.tasks.map(t => t.title)).toEqual([title])
    expect(result.timePoints).toHaveLength(1)
    if (text.includes('需要盖章')) expect(result.materials[0].formatRequirements.join('')).toContain('盖章')
  })

  it('does not attach a new revision to an unrelated earlier deadline', () => {
    const result = recognize('6月15日前交作品。课程答辩原定于6月18日，现调整为6月21日9:00。')
    expect(result.tasks.map(t => t.title)).toEqual(['交作品'])
    expect(result.events).toHaveLength(1)
    expect(result.timePoints.map(p => p.normalizedValue?.slice(0, 16))).toEqual(['2026-06-15', '2026-06-21T09:00'])
  })

  it('distinguishes alternatives and optional events from mandatory participation', () => {
    const result = recognize('请于9月1日前提交视频或海报，二选一。技能培训自愿参加，9月8日17:30在实验楼举行。')
    expect(result.tasks).toHaveLength(1)
    expect(result.tasks[0].description).toContain('二选一')
    expect(result.materials.filter(m => m.required)).toHaveLength(0)
    expect(result.events).toHaveLength(1)
    expect(result.events[0].selected).toBe(false)
  })

  it.each([
    ['如已报名，请于6月5日前提交推荐信。', '提交推荐信'],
    ['若入围，6月5日前将初稿上传至教务系统。', '上传初稿'],
    ['若使用公共数据，6月5日前填写登记表并提交授权书。', '填写登记表', '提交授权书'],
  ])('does not turn a precondition into a task in %s', (text, ...titles) => {
    const result = recognize(text)
    expect(result.tasks.map(t => t.title)).toEqual(titles)
    for (const task of result.tasks) {
      expect(task.selected).toBe(false)
      expect(task.description).toMatch(/若|如/)
      expect(result.timePoints.find(t => t.tempId === task.timePointTempIds[0])?.normalizedValue).toBe('2026-06-05')
    }
  })

  it('distinguishes a venue from the report to hand in afterwards', () => {
    const result = recognize('成长讲座于9月2日14:30在学术报告厅举行。9月3日前上传讲座报告。')
    expect(result.tasks.map(t => t.title)).toEqual(['上传讲座报告'])
    expect(result.events).toMatchObject([{ title: '成长讲座', location: '学术报告厅' }])
  })

  it('keeps negative context from contaminating the next affirmative action', () => {
    const result = recognize('无需填写纸质申请表，但须提交电子申请表。学院负责统一上传名单。')
    expect(result.tasks.map(t => [t.title, t.selected])).toEqual([['提交电子申请表', true]])
  })

  it('does not make two equally valid deadlines simultaneously active', () => {
    const result = recognize('9月5日或9月6日提交调查报告。')
    expect(result.timePoints).toHaveLength(2)
    expect(result.timePoints.every(point => point.needsConfirmation && !point.selected)).toBe(true)
  })

  it('preserves both endpoints of an event and does not treat the end as another task', () => {
    const result = recognize('请于9月12日23:30至次日01:00参加交流会。')
    expect(result.tasks).toEqual([])
    expect(result.events).toHaveLength(1)
    const [event] = result.events
    expect(result.timePoints.map(t => [t.tempId, t.type, t.normalizedValue?.slice(0, 16)])).toEqual([
      [event.startTimePointTempId, 'event_start', '2026-09-12T23:30'],
      [event.endTimePointTempId, 'event_end', '2026-09-13T01:00'],
    ])
  })
})

describe('免交和转折两侧的日期', () => {
  it.each(['纸质版免交', '免交纸质版', '申请表免于提交', '明天17点前免上传报告', '讲义可以不交'])('豁免不生成交件 %s', body => {
    const r = recognize(body + '。')
    expect([r.tasks, r.materials, r.timePoints]).toEqual([[], [], []])
  })

  it.each(['申请表可不交', '暂缓提交讲义', '无需上传摘要', '免交成绩单', '手稿先不交', '纸质版请勿提交'])(
    '只取转折后要求的日期 %s', clause => {
      const positive = '后天17点前请提交研究计划书'
      const r = recognize('明天16点前' + clause + '但' + positive + '。')
      expect(r.tasks).toMatchObject([{ title: '提交研究计划书', selected: true }])
      expect(r.materials).toMatchObject([{ name: '研究计划书' }])
      expect(r.timePoints).toMatchObject([{ normalizedValue: '2026-03-10T17:00:00+08:00' }])
      expect(r.evidence.some(e => e.quote.includes(positive))).toBe(true)
    },
  )

  it.each(['填写免交申请表', '下载免交申请表', '提交免交申请表', '上传免交证明'])('保留明确的申请文件 %s', title => {
    const r = recognize('请于明天17点前' + title + '。')
    expect(r.tasks).toMatchObject([{ title, selected: true }])
    expect(r.materials).toMatchObject([{ name: title.slice(2), selected: true }])
  })

  it('免交身份限定下一项要求', () => {
    const r = recognize('免交申请表的同学，请明天17点提交说明。')
    expect(r.tasks).toMatchObject([{ title: '提交说明', selected: false }])
    expect(r.materials).toMatchObject([{ name: '说明', selected: false }])
  })

  it('保留转折前的单独提交，不保留免交件日期', () => {
    const r = recognize('明天16点前提交研究计划书但是后天17点前不用交成绩单。')
    expect(r.tasks).toMatchObject([{ title: '提交研究计划书', selected: true }])
    expect(r.timePoints).toMatchObject([{ normalizedValue: '2026-03-09T16:00:00+08:00' }])
  })

  it('不吞掉免交之后的参会要求，仍识别否定的参会安排', () => {
    const r = recognize('申请表可不交但请参加明天15点的说明会。')
    expect(r.events).toMatchObject([{ title: '参加说明会', selected: true }])
    expect(r.timePoints).toMatchObject([{ normalizedValue: '2026-03-09T15:00:00+08:00' }])
    expect(recognize('报名表可不交但不用参加明天15点的说明会。').events).toEqual([])
  })

  it.each(['不得不', '不可不', '不能不', '不可以不'])('双重否定不与免交相混 %s', word => {
    expect(recognize('明天16点前' + word + '提交申请表。').tasks).toMatchObject([{ title: '提交申请表', selected: true }])
  })
})

describe('交件动作的否定范围', () => {
  it.each([
    '申请表可不交', '纸质版可以不交', '报告不上传', '申请表可以不提交', '申请表暂时不交',
    '纸质版不再交', '复习讲义不交', '申请表先不交', '讲义暂不提交', '暂缓提交讲义',
    '报告不必提交', '纸质版暂缓上传', '暂时不交纸质版', '可以不交报名表', '申请表不可提交',
    '明天16点前可不交申请表', '明天18点开会后可以不交讲义', '无需交', '请勿上传',
    '无需交申请表', '请勿上传记录', '可以不参加', '明天18点可以不参加培训',
  ])('不从“%s”生成默认义务或孤立材料', quote => {
    const r = recognize(quote + '。')
    expect(r.tasks.filter(t => t.selected)).toEqual([])
    expect(r.events.filter(e => e.selected)).toEqual([])
    expect(r.materials).toEqual([])
    expect(r.timePoints.filter(t => t.selected)).toEqual([])
  })

  it.each(['不得不', '不可不', '不能不'])('保留“%s”的正向要求和原文', word => {
    for (const quote of ['申请表' + word + '提交', word + '提交申请表']) {
      const r = recognize(quote + '。')
      expect(r.tasks).toMatchObject([{ title: '提交申请表', description: quote, selected: true }])
      expect(r.materials).toMatchObject([{ name: '申请表', selected: true }])
    }
    const meeting = recognize('明天18点' + word + '参加培训。')
    expect(meeting.events).toMatchObject([{ title: '参加培训', selected: true }])
    expect(meeting.timePoints).toMatchObject([{ rawText: '明天18点', selected: true }])
  })

  it.each([
    ['只交电子版，纸质版不再提交', '交电子版'],
    ['请上传电子版，纸质版可不交', '上传电子版'],
    ['申请表可不交，但请上传照片', '上传照片'],
    ['申请表可不交但必须上传照片', '上传照片'],
    ['只交电子版不交纸质版', '交电子版'],
    ['讲义暂不提交，先上传报告', '上传报告'],
    ['请确认是否可以不交报名表', '确认是否可以不交报名表'],
  ])('保留独立请求 %s', (body, title) => {
    expect(recognize(body + '。').tasks).toMatchObject([{ title, selected: true }])
  })

  it.each(['不交申请表的同学，请上传说明', '不交申请表的同学请上传说明', '如果不提交申请表，请上传说明'])(
    '将“%s”中的前提保留在后续请求上', quote => {
      const r = recognize(quote + '。')
      expect(r.tasks).toMatchObject([{ title: '上传说明', description: quote, selected: false }])
      expect(r.materials).toMatchObject([{ name: '说明', selected: false }])
    },
  )

  it('不会让另一个时间或免交内容污染已明确的报告', () => {
    const r = recognize('今天16点上传课程报告并明天18点开会后可不交讲义。')
    expect(r.tasks).toMatchObject([{ title: '上传课程报告', selected: true }])
    expect(r.materials).toMatchObject([{ name: '课程报告', selected: true }])
    expect(r.timePoints).toMatchObject([{ rawText: '今天16点', selected: true }])
  })
})
