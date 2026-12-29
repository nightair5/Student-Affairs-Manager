import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { isRecognitionResult } from './schema'

function recognize(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date('2026-08-08T08:00:00+08:00'), timezone: 'Asia/Shanghai', projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(ref => content.includes(ref.quote))).toBe(true)
  const tasks = [...result.standaloneTasks, ...result.milestones.flatMap(stage => stage.tasks)]
  return { ...result, tasks, titles: tasks.map(task => task.title) }
}

describe('actions in the same meeting or procedure', () => {
  it('keeps the meeting, the check-in and the second event distinct', () => {
    const r = recognize('录用的同学看这里：9月1日7:30东门集合要签到，下午13:00体育馆还有岗位轮换说明会。')
    expect(r.titles).toEqual(['完成签到'])
    expect(r.tasks[0]).toMatchObject({ selected: false, timePointTempIds: [] })
    expect(r.tasks[0].description).toContain('集合要签到')
    expect(r.events[0]).toMatchObject({ title: '集合', location: '东门', selected: false })
    expect(r.events[1]).toMatchObject({ title: '岗位轮换说明会', location: '体育馆' })
    expect(r.timePoints.map(t => [t.type, t.normalizedValue])).toEqual([
      ['event_start', '2026-09-01T07:30:00+08:00'], ['event_start', '2026-09-01T13:00:00+08:00'],
    ])
  })

  it.each([
    ['10月6日8点在东门集合请签到。', '完成签到'],
    ['明天上午9点参加例会须汇报课题进展。', '汇报课题进展'],
    ['9月2日9:00到东门集合后完成签到。', '完成签到'],
    ['10月5日下午3点开例会，会上说一下实验进度。', '说一下实验进度'],
    ['9月8日15:30综合楼214开安全例会，别忘了上月安全巡查记录，还要说一下整改进度。', '说一下整改进度'],
  ])('does not turn a meeting start into a task deadline in %s', (source, title) => {
    const r = recognize(source)
    expect(r.titles).toEqual([title])
    expect(r.tasks[0].timePointTempIds).toEqual([])
    expect(r.events).toHaveLength(1)
    expect(r.timePoints.map(t => t.type)).toEqual(['event_start'])
    expect(r.materials).toEqual([])
  })

  it.each([
    ['借设备带校园卡、交设备借用单就行，附件《设备目录》只是看看，不用交。', ['带校园卡', '交设备借用单'], ['校园卡', '设备借用单']],
    ['请出示学生证、提交场地申请表即可。', ['出示学生证', '提交场地申请表'], ['学生证', '场地申请表']],
    ['申请设备借用时，应出示校园卡并提交设备借用单。', ['出示校园卡', '提交设备借用单'], ['校园卡', '设备借用单']],
    ['请带校园卡、借书证、交场地申请表。', ['带校园卡、借书证', '交场地申请表'], ['校园卡', '借书证', '场地申请表']],
  ] as const)('splits only independently stated actions in %s', (source, titles, materials) => {
    const r = recognize(source)
    expect(r.titles).toEqual(titles)
    expect(r.materials.map(m => m.name)).toEqual(materials)
    for (const m of r.materials) {
      const owner = r.tasks.find(t => t.title.includes(m.name))!
      expect(m.relatedTaskTempIds).toEqual([owner.tempId])
      expect(owner.materialTempIds).toContain(m.tempId)
    }
  })

  it('keeps a shared deadline and condition on an explicit pair of tasks', () => {
    const r = recognize('若已入围，请在9月8日前提交申请表、上传个人照片。')
    expect(r.titles).toEqual(['提交申请表', '上传个人照片'])
    expect(r.tasks.map(t => t.selected)).toEqual([false, false])
    expect(r.tasks.map(t => r.timePoints.find(p => p.tempId === t.timePointTempIds[0])?.normalizedValue)).toEqual(['2026-09-08', '2026-09-08'])
  })

  it.each(['请携带校园卡、设备借用单。', '请提交汇报稿、签到表。', '请携带校园卡、交通卡。', '请提交报告、交接单。', '请提交海报、交互图表。'])('keeps a material list together in %s', source => {
    const r = recognize(source)
    expect(r.tasks).toHaveLength(1)
    expect(r.materials).toHaveLength(2)
    expect(r.materials.every(m => m.relatedTaskTempIds[0] === r.tasks[0].tempId)).toBe(true)
  })

  it.each([
    '校园卡、设备借用单是办理所需。', '明天9点参加例会，签到表见附件。', '明天9点在东门集合，签到处在大厅。',
    '明天9点参加例会，班长负责汇报整改进度。', '明天9点参加例会，无需汇报进展。',
    '明天9点在东门集合，参会证不用带。', '明天9点在东门集合，签到记录仅供参考。',
    '无需带校园卡、交设备借用单。', '老师会带校园卡、交设备借用单。', '请勿带校园卡、交设备借用单。',
    '请知悉，海报无需提交。', '明天9点参加例会。下期再说一下实验进度。',
  ])('does not add an absent student instruction in %s', source => {
    expect(recognize(source).titles).toEqual([])
  })

  it('never promotes preparation to a requirement to bring a record', () => {
    const r = recognize('材料先准备上月安全巡查记录。明天9点参加例会，需要说明整改进度。')
    expect(r.titles).toEqual(['准备上月安全巡查记录', '说明整改进度'])
  })

  it.each([
    ['请携带学生卡。', '携带学生卡', '学生卡'],
    ['请提交在读证明。', '提交在读证明', '在读证明'],
    ['学生须上传应届生证明。', '上传应届生证明', '应届生证明'],
    ['请提交学生干部登记表。', '提交学生干部登记表', '学生干部登记表'],
  ])('does not strip an audience or time prefix out of a material name in %s', (source, title, name) => {
    const r = recognize(source)
    expect(r.titles).toEqual([title])
    expect(r.materials.map(m => m.name)).toEqual([name])
  })

  it.each([
    ['仅已录用志愿者：先于9月1日7:30到东门参加岗前集合并签到，13:00再到体育馆参加岗位轮换说明会。', '已录用志愿者'],
    ['已录用迎新志愿者须于9月1日7:30在东门集合并完成签到，同日13:00赴体育馆参加岗位轮换说明会。', '已录用迎新志愿者'],
    ['迎新志愿者9月1日7:30在东门参加岗前集合，完成签到；当日13:00在体育馆参加岗位轮换说明会。仅已录用志愿者执行。', '仅已录用志愿者'],
    ['录用的同学看这里：9月1日7:30东门集合要签到，下午13:00体育馆还有岗位轮换说明会。', '录用的同学'],
    ['仅限入围学生：9月1日8点东门集合请签到，9月2日9点参加培训。', '仅限入围学生'],
  ])('preserves one common audience on all items for %s', (source, audience) => {
    const r = recognize(source)
    expect(r.ambiguities.filter(a => a.field === '适用对象')).toHaveLength(1)
    expect(r.events).toHaveLength(2)
    expect(r.tasks).toHaveLength(1)
    for (const item of [...r.events, ...r.tasks]) {
      expect(item.selected).toBe(false)
      expect(r.evidence.some(e => item.evidenceIds.includes(e.id) && e.quote.includes(audience))).toBe(true)
    }
  })

  it.each(['。', '\n', '，全体同学', '，其他同学', '，所有人'])('does not extend an audience through %s', separator => {
    const r = recognize('仅限入围学生：9月1日8点东门集合请签到' + separator + '9月2日9点参加培训。')
    expect(r.events).toHaveLength(2)
    expect(r.events[1].selected).toBe(true)
  })

  it('keeps the original source offsets while joining a procedural context and an action list', () => {
    const source = '申请场地使用时，应出示校园卡、交借用单。'
    const r = recognize(source)
    expect(r.titles).toEqual(['出示校园卡', '交借用单'])
    expect(r.tasks[0].description).toBe('申请场地使用时，应出示校园卡')
    expect(r.tasks[1].description).toBe(source.slice(0, -1))
  })

  it('does not borrow a deadline or audience from an unrelated task before an undated meeting', () => {
    const r = recognize('若已入围，请在9月8日前提交申请表。集合请签到。')
    expect(r.titles).toEqual(['提交申请表', '完成签到'])
    expect(r.tasks[1]).toMatchObject({ description: '集合请签到', selected: true, timePointTempIds: [] })
  })
})
