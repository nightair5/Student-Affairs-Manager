import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { CalendarPage } from './CalendarPage'

function display(location?: string) {
  const now = new Date()
  now.setHours(14, 0, 0, 0)
  const instant = now.toISOString()
  const event = { title: '面试', description: '甲楼或乙楼', startAt: instant, endAt: null, evidenceIds: [],
    needsConfirmation: false, createdAt: instant, updatedAt: instant }
  const props: ComponentProps<typeof CalendarPage> = {
    tasks: [], events: [{...event, id: 'check', location }, { ...event, id: 'clear', location: '南楼' }],
    venueChecks: new Map([['check', '地点待核对，展开查看原文']]), eventNotes: new Map([['check', '带报名表']]),
    stageLabels: new Map([['check', '复赛']]), courseBlocks: [], onOpenTask: vi.fn(),
    onAddCourseBlock: vi.fn(), onRemoveCourseBlock: vi.fn(),
  }
  return renderToStaticMarkup(createElement(CalendarPage, props))
}

describe('confirmed event questions in the day agenda', () => {
  it('shows a single venue check with stage and material, outside the month cells', () => {
    const html = display()
    expect(html.match(/地点待核对，展开查看原文/gu)).toHaveLength(1)
    expect(html.slice(0, html.indexOf('calendar-agenda'))).not.toContain('地点待核对')
    expect(html).toContain('复赛 · 面试')
    expect(html).toContain('原文提醒“带报名表”')
    expect(html).toContain('南楼')
    expect(html).toContain('甲楼或乙楼')
  })
  it('never warns over a confirmed location', () => {
    const html = display('新礼堂')
    expect(html).toContain('新礼堂')
    expect(html).not.toContain('地点待核对')
  })
})
