import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewFacts'
import { isRecognitionResult } from './schema'

function read(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名双渠道通知', projects: [],
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(e => content.includes(e.quote))).toBe(true)
  return { ...result, tasks: tasksOf(result) }
}

const start = '请于4月7日前填写报名表，'
const first = '4月12日10点前'
const head = start + first
const paper = '交到院办'
const online = '上传至教学平台'
const double = head + paper + '并' + online

describe('同一份材料并列线下交件和线上上传', () => {
  for (const printed of ['', '4月9日前打印，']) for (const reverse of [false, true]) {
    const clauses = reverse ? [online, paper] : [paper, online]
    const routes = reverse ? ['教学平台', '院办'] : ['院办', '教学平台']
    it.each(['并', '并且', '并同时', '并于4月14日12点前', '，4月14日12点前', '，另于4月14日12点前'])(
      '交件各自有材料和时间 ' + printed + clauses[0] + ' %s ' + clauses[1], join => {
        const content = start + printed + first + clauses.join(join) + '。'
        const r = read(content)
        const inferred = join.startsWith('，')
        expect(r.tasks.map(t => t.title)).toEqual([
          '填写报名表', ...printed ? ['打印报名表'] : [], ...reverse ? ['上传报名表', '交报名表'] : ['交报名表', '上传报名表'],
        ])
        const prior = r.tasks.at(-3)!
        expect(r.tasks.slice(-2).map(t => t.dependencyTempIds)).toEqual([[prior.tempId], [prior.tempId]])
        expect(r.tasks.at(-1)).toMatchObject({ selected: !inferred, inferenceLevel: inferred ? 'strong_inference' : 'explicit' })
        expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(inferred)
        expect(r.materials).toHaveLength(r.tasks.length)
        expect(r.timePoints).toHaveLength(r.tasks.length)
        expect(r.materials.slice(-2).map(m => m.submissionChannel)).toEqual(routes)
        expect(r.timePoints.slice(-2).map(p => p.normalizedValue)).toEqual([
          '2026-04-12T10:00:00+08:00', join.includes('14日') ? '2026-04-14T12:00:00+08:00' : '2026-04-12T10:00:00+08:00',
        ])
        for (const [i, task] of r.tasks.entries()) {
          const selected = !inferred || i !== r.tasks.length - 1
          const file = r.materials[i]
          expect(file).toMatchObject({ name: '报名表', selected, relatedTaskTempIds: [task.tempId] })
          expect(task.materialTempIds).toEqual([file.tempId])
          expect(r.timePoints[i]).toMatchObject({ selected, relatedTaskTempIds: [task.tempId], relatedMaterialTempIds: [file.tempId] })
          if (file.submissionChannel) expect(r.evidence.some(e => file.evidenceIds.includes(e.id)
            && e.quote.includes('报名表') && e.quote.includes(file.submissionChannel!))).toBe(true)
        }
      })
  }
  it.each(['提交报名表至院办并上传至教学平台', '将报名表交到院办并上传至教学平台', '交报名表到院办并上传至教学平台',
    '上传报名表至教学平台并交到院办'])('不用填写步骤也保留两次交件 %s', clause => {
    const r = read('请于' + first + clause + '。')
    expect(r.tasks).toHaveLength(2)
    expect(r.tasks.every(t => t.selected && !t.dependencyTempIds.length && t.actionObject === '报名表')).toBe(true)
    expect(r.materials.map(m => m.submissionChannel).sort()).toEqual(['院办', '教学平台'].sort())
    expect(r.timePoints.map(p => p.rawText)).toEqual([first, first])
  })
  it('显式重复表名仍依赖同一次填写', () => {
    const r = read(head + paper + '并上传报名表至教学平台。')
    expect(r.tasks.map(t => t.dependencyTempIds)).toEqual([[], [r.tasks[0].tempId], [r.tasks[0].tempId]])
  })
  it('其他材料不继承填表依赖', () => {
    const r = read(head + paper + '并上传成绩单至教学平台。')
    expect(r.tasks.at(-1)).toMatchObject({ actionObject: '成绩单', selected: true, dependencyTempIds: [] })
    expect(r.materials.at(-1)).toMatchObject({ name: '成绩单', submissionChannel: '教学平台' })
  })
  it.each(['以上均取消', '上述要求取消', '以上均由老师负责'])('同时撤回两个渠道和前置步骤 %s', tail => {
    const r = read(double + '。' + tail + '。')
    expect(r.tasks.some(t => t.selected)).toBe(false)
    expect(r.materials.some(m => m.selected)).toBe(false)
    expect(r.timePoints.some(p => p.selected)).toBe(false)
    expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })
  it('仅撤销上传不影响交到院办', () => {
    const r = read(double + '，无需上传。')
    expect(r.tasks.map(t => t.selected)).toEqual([true, true, false])
    expect(r.tasks[1].dependencyTempIds).toEqual([r.tasks[0].tempId])
  })
  it.each(['并请勿上传至教学平台', '并由班长上传至教学平台', '。上传至教学平台', '并上传至教学平台吗？',
    '并确认是否上传至教学平台', '或上传至教学平台'])('不强加第二次交件 %s', clause => {
      const r = read(head + paper + clause + '。')
      expect(r.tasks.some(t => t.title === '上传报名表' && t.selected)).toBe(false)
      expect(r.materials.some(m => m.submissionChannel === '教学平台' && m.selected)).toBe(false)
    })
  it('多个对象不猜哪份要再传', () => {
    const r = read('请提交报名表和成绩单至院办并上传至教学平台。')
    expect(r.tasks.some(t => t.actionVerb === '上传' && t.selected)).toBe(false)
    expect(r.ambiguities.some(a => a.field === '提交要求')).toBe(true)
  })
})
describe('第二个交件动词与上传换位', () => {
  for (const verb of ['递交', '上交', '报送']) {
    it.each(['并', '并同时', '并且'])('上传后' + verb + ' %s', join => {
      const phrase = start + '4月9日前打印，' + first + online + join + verb + '至系办。'
      const r = read(phrase)
      expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', '打印报名表', '上传报名表', verb + '报名表'])
      expect(r.tasks.slice(2).every(t => t.dependencyTempIds.join() === r.tasks[1].tempId)).toBe(true)
      expect(r.timePoints.slice(2).map(p => p.rawText)).toEqual([first, first])
      expect(r.materials.slice(2).map(m => m.submissionChannel)).toEqual(['教学平台', '系办'])
      const cancelled = read(phrase + '以上均取消。')
      expect(cancelled.tasks.some(t => t.selected)).toBe(false)
    })
  }
})
describe('两个交件渠道的变更', () => {
  it.each(['交到院办或上传至教学平台', '上传至教学平台或交到院办'])('两个动作二选一不指定具体渠道 %s', part => {
    const r = read(head + part + '。')
    expect(r.tasks.map(t => t.title)).toEqual(['填写报名表', '提交报名表'])
    expect(r.timePoints.at(-1)).toMatchObject({ normalizedValue: '2026-04-12T10:00:00+08:00' })
    expect(r.materials.every(m => !m.submissionChannel)).toBe(true)
    expect(r.ambiguities.some(a => a.field === '提交渠道')).toBe(true)
  })
  it.each(['无需交到院办', '无需交', '无需提交'])('撤掉直接交件保留上传 %s', tail => {
    const r = read(double + '，' + tail + '。')
    expect(r.tasks.map(t => t.selected)).toEqual([true, false, true])
    expect(r.timePoints.map(t => t.selected)).toEqual([true, false, true])
    expect(r.tasks[2].dependencyTempIds).toEqual([r.tasks[0].tempId])
  })
  it('撤掉填写时两个交件都不再强制依赖填写', () => {
    const r = read(double + '，无需填写。')
    expect(r.tasks.map(t => t.selected)).toEqual([false, true, true])
    expect(r.tasks.slice(1).every(t => !t.dependencyTempIds.length)).toBe(true)
  })
  it('改线上截止不改变院办截止', () => {
    const r = read(double + '，现改为4月15日前上传至教学平台。')
    expect(r.timePoints.map(t => t.normalizedValue)).toEqual(['2026-04-07', '2026-04-12T10:00:00+08:00', '2026-04-15'])
    expect(r.tasks.slice(1).every(t => t.dependencyTempIds.join() === r.tasks[0].tempId)).toBe(true)
  })
})
