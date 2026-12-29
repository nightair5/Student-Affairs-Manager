import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function recognize(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '通知', projects: [],
    referenceTime: new Date('2026-08-08T08:00:00+08:00'), timezone: 'Asia/Shanghai',
  })
  expect(isRecognitionResult(result)).toBe(true)
  expect(result.evidence.every(ref => content.includes(ref.quote))).toBe(true)
  return { ...result, tasks: tasksOf(result), notes: result.ambiguities.filter(a => a.field === '会前材料') }
}

const meeting = '10月8日15:30综合楼214开班会'

describe('meeting materials without a stated action', () => {
  it.each(['别忘了上月班级检查记录', '记得报名表', '别忘了签到表', '请记得汇报稿', '别忘了  本周工作记录'])('quotes %s without creating a task or borrowing the event time', reminder => {
    const result = recognize(meeting + '，' + reminder + '，还要说一下整改进度。')
    expect(result.notes).toHaveLength(1)
    const [note] = result.notes
    expect(note.message).toContain(reminder)
    expect(note.message).not.toMatch(/携带|必须|提交/u)
    expect(result.evidence.find(e => e.id === note.evidenceIds[0])?.quote).toBe(reminder)
    expect(result.events).toMatchObject([{ title: '班会', description: meeting, selected: true }])
    expect(result.events[0].evidenceIds).toContain(note.evidenceIds[0])
    expect(result.tasks).toMatchObject([{ title: '说一下整改进度', selected: true, timePointTempIds: [] }])
    expect(result.materials).toEqual([])
    expect(result.timePoints).toMatchObject([{ type: 'event_start', normalizedValue: '2026-10-08T15:30:00+08:00' }])
    expect(result.timePoints[0].evidenceIds).not.toContain(note.evidenceIds[0])
  })

  it.each([
    ['别忘了准备上月检查记录', '准备', '上月检查记录'],
    ['记得带签到表', '带', '签到表'],
    ['记得带上月检查记录', '带', '上月检查记录'],
    ['别忘了带上周交流记录', '带', '上周交流记录'],
    ['记得带上学生证', '带上', '学生证'],
    ['请记得出示参会证', '出示', '参会证'],
  ])('keeps the explicit action in %s', (instruction, actionVerb, actionObject) => {
    const result = recognize(meeting + '，' + instruction + '。')
    expect(result.notes).toEqual([])
    expect(result.tasks).toMatchObject([{ actionVerb, actionObject, inferenceLevel: 'explicit', selected: true, timePointTempIds: [] }])
    expect(result.materials).toMatchObject([{ name: actionObject, relatedTaskTempIds: [result.tasks[0].tempId] }])
    expect(result.timePoints.map(t => t.type)).toEqual(['event_start'])
  })

  it.each([
    '，别忘了设备目录。', '，别忘了设备清单仅供参考。', '，别忘了工作记录，不用带。',
    '，别忘了资料可自带。', '，别忘了自愿提交的报告。', '，别忘了签到表可选。',
    '，别忘了上月记录，无需提交。', '，别忘了带上可选材料。', '，不用带学生证。',
    '。别忘了上月工作记录。', '\n别忘了上月工作记录。', '，另有安排，别忘了上月记录。',
  ])('does not make a task or attach an unrelated note across %s', suffix => {
    const result = recognize(meeting + suffix)
    expect(result.notes).toEqual([])
    expect(result.tasks).toEqual([])
    expect(result.materials).toEqual([])
  })

  it('associates the reminder only with the immediately preceding meeting', () => {
    const result = recognize('10月8日9点开例会。' + meeting + '，别忘了上月工作记录。')
    expect(result.events).toHaveLength(2)
    expect(result.notes).toHaveLength(1)
    expect(result.events[0].evidenceIds).not.toContain(result.notes[0].evidenceIds[0])
    expect(result.events[1].evidenceIds).toContain(result.notes[0].evidenceIds[0])
  })
})
