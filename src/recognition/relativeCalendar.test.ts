import { describe, expect, it } from 'vitest'
import { localGraph } from './localGraph'
import { extractLocalTimes } from './localTime'

const sunday = new Date('2023-12-31T02:00:00Z')
const shanghai = 'Asia/Shanghai'
const newYork = 'America/New_York'

function schedule(content: string, referenceTime = sunday, timezone = shanghai) {
  const graph = localGraph({ content, sourceType: 'text', sourceTitle: '匿名通知', timezone, referenceTime, projects: [] })
  for (const entry of graph.evidence) expect(content).toContain(entry.quote)
  const point = (id?: string | null) => graph.timePoints.find(p => p.tempId === id)
  return {
    ...graph,
    task: (title: string) => point(graph.tasks.find(t => t.title === title)?.timePointTempIds[0]),
    event: (title: string) => point(graph.events.find(e => e.title === title)?.startTimePointTempId),
  }
}

const pending = { precision: 'relative', normalizedValue: null, needsConfirmation: true, selected: false }

describe('relative days belong to their own action, relative offsets require an anchor', () => {
  it('distinguishes consecutive Mondays across the year end and keeps the complete original phrase', () => {
    const g = schedule('下下周一14点参加培训，下周一10点前提交报告，大后天12点前上传照片。')
    expect(g.event('参加培训')).toMatchObject({ rawText: '下下周一14点', normalizedValue: '2024-01-08T14:00:00+08:00' })
    expect(g.task('提交报告')).toMatchObject({ rawText: '下周一10点前', normalizedValue: '2024-01-01T10:00:00+08:00' })
    expect(g.task('上传照片')).toMatchObject({ rawText: '大后天12点前', normalizedValue: '2024-01-03T12:00:00+08:00' })
  })

  it('counts calendar days through leap day and treats a bare Friday as unresolved', () => {
    const g = schedule('今天13点参加培训，明天14点上传照片，后天15点前提交报告，周五17点参加会议，大后天18点领取资料。',
      new Date('2024-02-28T04:00:00Z'))
    expect(g.event('参加培训')?.normalizedValue).toBe('2024-02-28T13:00:00+08:00')
    expect(g.task('上传照片')?.normalizedValue).toBe('2024-02-29T14:00:00+08:00')
    expect(g.task('提交报告')?.normalizedValue).toBe('2024-03-01T15:00:00+08:00')
    expect(extractLocalTimes('周五17点开会', sunday, shanghai)[0]).toMatchObject({
      rawText: '周五17点', normalizedValue: null, needsConfirmation: true,
    })
    expect(g.event('参加会议')).toMatchObject({ ...pending, rawText: '周五17点' })
    expect(g.task('领取资料')?.normalizedValue).toBe('2024-03-02T18:00:00+08:00')
  })

  it('uses the local Monday boundary for the same instant in two zones', () => {
    const instant = new Date('2023-12-31T17:00:00Z')
    const text = '下下星期一09:30参加讲座，下周一10点前提交报告。'
    const a = schedule(text, instant, shanghai)
    const b = schedule(text, instant, newYork)
    expect(a.event('参加讲座')?.normalizedValue).toBe('2024-01-15T09:30:00+08:00')
    expect(a.task('提交报告')?.normalizedValue).toBe('2024-01-08T10:00:00+08:00')
    expect(b.event('参加讲座')?.normalizedValue).toBe('2024-01-08T09:30:00-05:00')
    expect(b.task('提交报告')?.normalizedValue).toBe('2024-01-01T10:00:00-05:00')
  })

  it.each([
    ['2024-03-10T03:30:00Z', '2024-03-12T09:00:00-04:00', '2024-03-18T12:00:00-04:00'],
    ['2024-11-03T03:30:00Z', '2024-11-05T09:00:00-05:00', '2024-11-11T12:00:00-05:00'],
  ])('uses the offset on the requested date across DST at %s', (instant, event, task) => {
    const g = schedule('大后天上午九点参加讲座，下下周一中午前提交报告。', new Date(instant), newYork)
    expect(g.event('参加讲座')?.normalizedValue).toBe(event)
    expect(g.task('提交报告')?.normalizedValue).toBe(task)
  })

  it.each(['三天后', '3天后', '三天后的', '一周后', '两周之后', '两个工作日后', '下周', '周末', '下下下周一', '大大后天'])(
    'does not borrow the previous event date or match a shorter suffix in %s', (phrase) => {
      const g = schedule('今天14点参加培训，' + phrase + '17点前提交报告，2024年1月8日15点上传照片。')
      expect(g.event('参加培训')?.normalizedValue).toBe('2023-12-31T14:00:00+08:00')
      expect(g.task('提交报告')).toMatchObject({ ...pending, rawText: phrase + '17点前' })
      expect(g.task('上传照片')?.normalizedValue).toBe('2024-01-08T15:00:00+08:00')
    },
  )

  it.each(['5天内17点前', '一周之内', '三个工作日内', '两个小时后17点前', '24小时内', '两小时后', '下周末', '下周', '未来三天内', '今天起 3 天内'])(
    'keeps one complete duration for review in %s', phrase => {
      const g = schedule('今天14点参加培训，' + phrase + '提交报告。')
      expect(g.task('提交报告')).toMatchObject({ ...pending, rawText: phrase })
      expect(g.timePoints).toHaveLength(2)
    },
  )

  it.each(['下 周 五 17 点', '下个 星期 五 17点', '下周星期五17点'])('keeps spaced weekdays as a unit in %s', phrase => {
    const g = schedule('今天14点参加培训，' + phrase + '前提交报告。')
    expect(g.task('提交报告')).toMatchObject({ rawText: phrase + '前', normalizedValue: '2024-01-05T17:00:00+08:00' })
  })

  it('keeps a full date even when a day is followed by 后', () => {
    const terms = ['2024年1月3日', '4月9日', '10日']
    const values = extractLocalTimes('2024年1月3日后，4月9日至10日', sunday, shanghai)
    expect(values.map(t => t.rawText)).toEqual(terms)
    expect(values.map(t => t.normalizedValue)).toEqual(['2024-01-03', '2024-04-09', '2024-04-10'])
  })

  it.each([
    '提交本周周报', '提交下周课表', '下载下周会议材料', '核对本周出勤记录',
    '上传三天内的核酸报告', '提交三天内拍摄的照片', '提交一周内的考勤表', '提交下周五的活动计划',
    '上传上周一的课堂记录', '提交三天后活动的计划书', '提交下周课程表和实习报告',
  ])('does not consume a document modifier or create a competing deadline in %s', title => {
    const g = schedule('请于明天17点前' + title + '。')
    expect(g.tasks.map(t => t.title)).toEqual([title])
    expect(g.timePoints).toHaveLength(1)
    expect(g.task(title)).toMatchObject({ rawText: '明天17点前', normalizedValue: '2024-01-01T17:00:00+08:00' })
  })

  it('keeps a duration in a deadline annotation, without leaving parentheses on the name', () => {
    const g = schedule('请提交报告（一周内）。')
    expect(g.task('提交报告')).toMatchObject({ ...pending, rawText: '一周内' })
  })

  it('keeps the actual deadline before the verb even when the object mentions another week', () => {
    const g = schedule('请在下周五17点前提交上周学习报告。')
    expect(g.task('提交上周学习报告')).toMatchObject({ rawText: '下周五17点前', normalizedValue: '2024-01-05T17:00:00+08:00' })
    expect(g.timePoints).toHaveLength(1)
  })

  it('keeps an unanchored event interval for review and clears the inherited day', () => {
    const g = schedule('今天10点前提交报告，三天后14点至16点参加培训，17点上传照片。')
    expect(g.event('参加培训')).toMatchObject({ ...pending, rawText: '三天后14点' })
    expect(g.events[0].selected).toBe(false)
    expect(g.timePoints.find(t => t.type === 'event_end')).toMatchObject({ rawText: '16点', normalizedValue: null, selected: false })
    expect(g.task('上传照片')).toMatchObject({ normalizedValue: null, selected: false })
  })

  it('does not make a negated instruction actionable or fabricate an unspecified clock', () => {
    const g = schedule('下下周一无需提交报告，大后天参加讲座，明天14点上传照片。')
    expect(g.tasks.map(t => t.title)).toEqual(['上传照片'])
    expect(g.event('参加讲座')).toMatchObject({ ...pending, rawText: '大后天' })
    expect(g.task('上传照片')?.normalizedValue).toBe('2024-01-01T14:00:00+08:00')
  })

  it.each(['不是下下周一', '不在大后天'])('does not adopt a denied date in %s', (denied) => {
    const g = schedule('答辩' + denied + '14点举行，2024年1月3日17点前提交报告。')
    expect(g.events[0].selected).toBe(false)
    expect(g.timePoints[0]).toMatchObject(pending)
    expect(g.task('提交报告')?.normalizedValue).toBe('2024-01-03T17:00:00+08:00')
  })

  it('does not borrow a date for either end of a relative interval', () => {
    const g = schedule('今天10点前提交报告，三天后14点至五天后16点参加培训。')
    expect(g.timePoints.slice(1)).toMatchObject([
      { ...pending, rawText: '三天后14点' }, { ...pending, rawText: '五天后16点' },
    ])
    expect(g.events[0].selected).toBe(false)
  })

  it('leaves explicit clocks on the same day and hour-based publication offsets intact', () => {
    const terms = ['今天10点', '11点', '发布后48小时内', '公布后24小时内']
    const matches = extractLocalTimes(terms.join('，'), sunday, shanghai)
    expect(matches.map(t => t.rawText)).toEqual(terms)
    expect(matches.map(t => t.normalizedValue)).toEqual([
      '2023-12-31T10:00:00+08:00', '2023-12-31T11:00:00+08:00', null, null,
    ])
  })
})
