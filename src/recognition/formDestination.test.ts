import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewFacts'
import { isRecognitionResult } from './schema'

function read(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名院系通知', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(e => content.includes(e.quote))).toBe(true)
  return { ...result, tasks: tasksOf(result) }
}

const fill = '请于4月7日前填写报名表，'
const direct = fill + '4月12日10点前'
const places = ['院办', '系办', '学工办', '教务办', '校团委', '院团委', 'A302', 'B 205 室', '学院办公室', '教务处']

describe('院系地点与前置材料', () => {
  for (const [body, verb] of [['交到', '交'], ['交至', '交'], ['交回', '交回'], ['交回至', '交回'],
    ['把报名表交到', '提交'], ['将报名表递交至', '递交'], ['将报名表交回', '交回'], ['将报名表提交到', '提交']]) {
    it.each(places)('填表到' + body + '%s', place => {
      for (const print of [true, false]) {
        const head = fill + (print ? '4月9日前打印，' : '') + '4月12日10点前'
        const r = read(head + body + place + '。报名表须附成绩单。')
        expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', ...print ? ['打印报名表'] : [], verb + '报名表'])
        const last = r.tasks.at(-1)!
        expect(last).toMatchObject({ selected: true, dependencyTempIds: [r.tasks.at(-2)!.tempId], actionObject: '报名表' })
        expect(r.timePoints.at(-1)).toMatchObject({ selected: true, type: 'submission_deadline',
          relatedTaskTempIds: [last.tempId], normalizedValue: '2026-04-12T10:00:00+08:00' })
        expect(r.materials.slice(0, -2).every(m => m.submissionChannel === null)).toBe(true)
        expect(r.materials.slice(-2).map(m => m.name)).toEqual(['报名表', '成绩单'])
        for (const file of r.materials.slice(-2)) {
          expect(file).toMatchObject({ submissionChannel: place, relatedTaskTempIds: [last.tempId] })
          expect(r.evidence.some(e => file.evidenceIds.includes(e.id) && e.quote.includes(place))).toBe(true)
        }
      }
    })
  }
  it.each(['交到指定地点', '交至指定地点', '交到学院办公室或教务处', '交到学工办或A302', '提交至教务系统或教学平台'])(
    '不选定地点也保留明确的交件和日期 %s', text => {
      const r = read(direct + text + '。')
      expect(r.tasks).toMatchObject([{ title: '填写报名表' },
        { actionObject: '报名表', selected: true, dependencyTempIds: [r.tasks[0].tempId] }])
      expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07', '2026-04-12T10:00:00+08:00'])
      expect(r.materials.map(m => m.submissionChannel)).toEqual([null, null])
      expect(r.ambiguities.some(a => a.field === '提交渠道')).toBe(true)
    })
  it.each(['交到院办还是系办？', '交到院办或教务处？', '由辅导员交到院办', '不要交到系办', '请确认是否交到学工办',
    '无须交回院办', '由班长交回教务处', '学院统一交到校团委', '暂不交到A302'])('不误派 %s', text => {
    const r = read(direct + text + '。')
    expect(r.tasks.some(t => t.selected && t.actionObject === '报名表' && t.actionVerb !== '填写')).toBe(false)
    expect(r.materials.some(m => m.selected && m.submissionChannel)).toBe(false)
  })
  it.each(['将成绩单交至院办', '把成绩单交回学院办公室', '交回成绩单至校团委'])('不同材料不承接填表依赖 %s', text => {
    const r = read(direct + text + '。')
    expect(r.tasks).toMatchObject([{ title: '填写报名表' }, { actionObject: '成绩单', selected: true, dependencyTempIds: [] }])
    expect(r.materials[1].submissionChannel).toBeTruthy()
  })
  it.each(['请把报名表交回院办。', '报名表请交回系办。', '请将报名表交回教务处。'])('地点不能成为任务对象 %s', content => {
    const r = read(content)
    expect(r.tasks).toMatchObject([{ title: '交回报名表' }])
    expect(r.materials[0].submissionChannel).toBeTruthy()
  })
  it('渠道修订与原交件各自保留原文', () => {
    const r = read(direct + '交到院办，报名表提交地点改为系办。')
    expect(r.materials.map(m => m.submissionChannel)).toEqual([null, '系办'])
    expect(r.timePoints.at(-1)?.normalizedValue).toBe('2026-04-12T10:00:00+08:00')
  })
})
