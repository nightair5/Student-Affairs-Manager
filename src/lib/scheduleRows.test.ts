import { describe, expect, it, vi } from 'vitest'
import { createGoldenWorkspaceV8 } from '../domain/v2/fixtures'
import { workspaceV8ToLegacyView } from '../domain/v2/legacyView'
import { openWorkspace } from './openWorkspace'
import { scheduleRows, scheduleText } from './scheduleRows'
import { createWorkspaceData } from './workspace'

const view = workspaceV8ToLegacyView(createGoldenWorkspaceV8())
const task = { ...view.tasks[0], title: '提交报名表', deadline: '2027-01-02T07:00:00Z' }
const event = { ...view.events[0], title: '参加讲座', location: '到学院报告厅', startAt: '2027-01-02T09:00', endAt: '2027-01-02T10:30' }
const batch = { taskIds: [task.id], eventIds: [event.id] }
const zone = 'Asia/Shanghai'

describe('one-click notice results', () => {
  it('orders deadlines and events in local time and copies only the requested batch', () => {
    const rows = scheduleRows(batch, [task, { ...task, id: 'other', title: '其他通知' }], [event], zone)
    expect(rows.map(row => [row.label, row.title, row.clock])).toEqual([
      ['活动', '参加讲座', '09:00 – 10:30'], ['截止', '提交报名表', '15:00'],
    ])
    expect(scheduleText(rows)).toContain('学院报告厅')
    expect(scheduleText(rows)).not.toMatch(/其他通知|建议开工|到学院/u)
  })

  it('keeps an unscheduled task last and does not turn an all-day event into a midnight appointment', () => {
    const rows = scheduleRows(batch, [{ ...task, deadline: '' }], [{ ...event, startAt: '2027-02-01', endAt: null }], zone)
    expect(rows.map(row => row.clock)).toEqual(['未注明时刻', ''])
    expect(rows[1].day).toBe('待安排')
    expect(scheduleText(rows)).not.toMatch(/00:00|1970/u)
  })

  it('reflects edited tasks, excludes unconfirmed events and preserves a cross-day interval', () => {
    const edited = { ...task, title: '提交终稿', status: '已完成' as const }
    const rows = scheduleRows(batch, [edited], [{ ...event, needsConfirmation: true }], zone)
    expect(rows.map(item => [item.title, item.label])).toEqual([['提交终稿', '已完成']])
    const [overnight] = scheduleRows(batch, [], [{ ...event, startAt: '2027-01-01T22:00', endAt: '2027-01-02T01:00' }], zone)
    expect(overnight.clock).toMatch(/22:00 – .*1月2日.*01:00/u)
  })

  it('opens an empty local walkthrough only on first use and never clears earlier data', async () => {
    vi.stubGlobal('window', { location: { hostname: '127.0.0.1', search: '?start=empty' } })
    try {
      const save = vi.fn()
      const initial = await openWorkspace(async () => null, save, () => true, () => ({ getItem: () => null, setItem: vi.fn() }))
      expect(initial?.tasks).toHaveLength(0)
      const previous = createWorkspaceData([task], [])
      expect(await openWorkspace(async () => previous, save, () => true)).toBe(previous)
      expect(save).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
