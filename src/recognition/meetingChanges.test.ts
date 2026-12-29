import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from './pipeline'
import { tasksOf } from './reviewSelection'
import { isRecognitionResult } from './schema'

function recognize(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date('2026-03-08T08:00:00+08:00'), timezone: 'Asia/Shanghai', projects: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  for (const ref of result.evidence) expect(content).toContain(ref.quote)
  return result
}

describe('meeting time corrections retain the original evidence', () => {
  for (const [quote, hour, location = null] of [
    ['今天17点不开会，改为明天17点开会', '17'],
    ['今天17点不开会，改为明天17点', '17'],
    ['今天17点开会，改为明天17点开会', '17'],
    ['原定今天17点开会，现改到明天18点', '18'],
    ['今天17点开会改到明天18点', '18'],
    ['由今天17点开会改为明天18点开会', '18'],
    ['开会时间由今天17点调整为明天18点', '18'],
    ['今天17点在南楼开会，改为明天18点在北楼开会', '18', '北楼'],
    ['今天17点开会，改为明天18点在A101开会', '18', 'A101'],
  ] as const) it(quote, () => {
    const g = recognize(quote + '。')
    expect(tasksOf(g)).toEqual([])
    expect(g.events).toMatchObject([{ title: '开会', location, description: quote, selected: true }])
    const [event] = g.events
    expect(g.timePoints).toMatchObject([{
      tempId: event.startTimePointTempId, type: 'event_start', rawText: '明天' + hour + '点',
      normalizedValue: '2026-03-09T' + hour + ':00:00+08:00', selected: true,
    }])
    const note = g.ambiguities.find(a => a.field === '原活动时间')
    expect(note?.message).toContain('今天17点”不再生效')
    expect(g.evidence.some(e => e.quote === quote && event.evidenceIds.includes(e.id) && note?.evidenceIds.includes(e.id))).toBe(true)
  })

  for (const content of [
    '今天17点不开会。', '今天17点开会，现已取消。', '原定今天17点的会议取消。',
    '今天17点开会，改为明天17点开会，现已取消。', '尚未改为明天18点开会。', '会议尚未改为明天18点。',
  ]) {
    it('does not schedule ' + content, () => {
      const g = recognize(content)
      expect(g.events).toEqual([])
      expect(g.timePoints).toEqual([])
      expect(tasksOf(g)).toEqual([])
    })
  }

  for (const suffix of ['未改为明天18点开会。', '是否改为明天18点开会？', '改为明天18点？']) {
    it('does not turn a denial or question into a new meeting in ' + suffix, () => {
      const g = recognize('今天17点开会，' + suffix)
      expect(g.events).toMatchObject([{ title: '开会', description: '今天17点开会' }])
      expect(g.timePoints.map(p => p.rawText)).toEqual(['今天17点'])
    })
  }

  it('preserves the original date in an inline denial', () => {
    const quote = '今天17点开会未改为明天18点'
    const g = recognize(quote + '。')
    expect(g.events).toMatchObject([{ title: '开会', description: quote }])
    expect(g.timePoints.map(p => p.rawText)).toEqual(['今天17点'])
    expect(g.ambiguities.some(a => a.field === '原活动时间')).toBe(false)
  })

  it('holds a new date with no clock for confirmation', () => {
    const g = recognize('今天17点不开会，改为明天开会。')
    expect(g.events).toMatchObject([{ title: '开会', selected: false }])
    expect(g.timePoints).toMatchObject([{ rawText: '明天', normalizedValue: null, needsConfirmation: true, selected: false }])
  })

  it('does not inherit a negated location', () => {
    const g = recognize('今天17点不在南楼开会，改为明天18点开会。')
    expect(g.events).toMatchObject([{ title: '开会', location: null }])
    expect(g.timePoints.map(p => p.rawText)).toEqual(['明天18点'])
  })

  it('keeps an independent instruction and ignores a correction of a file name', () => {
    const g = recognize('今天17点开会，明天18点前提交报告，文件名改为学号。')
    expect(g.events).toMatchObject([{ title: '开会', description: '今天17点开会' }])
    expect(tasksOf(g)).toMatchObject([{ title: '提交报告' }])
    expect(g.timePoints.map(p => p.rawText)).toEqual(['今天17点', '明天18点前'])
  })

  for (const change of ['可能改为', '暂定改到', '拟调整为', '或将延期至']) {
    it('requires review for a proposed change ' + change, () => {
      const content = '今天17点开会，' + change + '明天18点开会'
      const g = recognize(content + '。')
      expect(g.events).toMatchObject([{ title: '开会', description: content, selected: false }])
      expect(g.timePoints).toMatchObject([{ rawText: '明天18点', normalizedValue: null, selected: false, needsConfirmation: true }])
      expect(g.ambiguities.map(a => a.field)).toContain('暂定时间')
      expect(g.ambiguities.map(a => a.field)).not.toContain('原活动时间')
    })
  }

  for (const suffix of ['改为明天17点开会，再改到后天18点开会', '改为明天17点，又改到后天18点开会',
    '改为明天17点开会，再改为后天18点', '改为明天17点开会，再改到后天18点在北楼开会']) {
    it('uses only the final confirmed meeting in ' + suffix, () => {
      const quote = '今天17点开会，' + suffix
      const g = recognize(quote + '。')
      expect(g.events).toMatchObject([{ title: '开会', description: quote, selected: true, location: suffix.includes('北楼') ? '北楼' : null }])
      expect(g.timePoints.map(p => p.rawText)).toEqual(['后天18点'])
      expect(g.ambiguities.find(a => a.field === '原活动时间')?.message).toContain('今天17点、明天17点')
    })
  }

  for (const quote of ['可能改为明天17点开会', '班会拟改到明天17点', '会议暂定调整到明天17点',
    '今天17点开会，改到明天12点开会，可能改到明天17点开会', '今天17点开会，改到明天12点，可能改到明天17点']) {
    it('does not auto-confirm an unsettled final change in ' + quote, () => {
      const g = recognize(quote + '。')
      expect(g.events).toMatchObject([{ description: quote, selected: false }])
      expect(g.timePoints).toMatchObject([{ rawText: '明天17点', selected: false, normalizedValue: null }])
      expect(g.ambiguities.map(a => a.field)).toEqual(['暂定时间'])
    })
  }

  it('stops at a new meeting or task without a revision phrase', () => {
    const g = recognize('今天17点开会，改为明天17点开会，后天18点开会，大后天12点前提交报告。')
    expect(g.events).toHaveLength(2)
    expect(g.timePoints.map(p => p.rawText)).toEqual(['明天17点', '后天18点', '大后天12点前'])
  })

  it('does not reassign the time of a separately named activity', () => {
    const g = recognize('今天17点开会，答辩由明天18点改至后天19点。')
    expect(g.events.map(e => e.title)).toEqual(['开会', '答辩'])
    expect(g.timePoints.map(p => p.rawText)).toEqual(['今天17点', '后天19点'])
  })
})
