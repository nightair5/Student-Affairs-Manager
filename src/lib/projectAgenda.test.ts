import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ArchivePage } from '../pages/ArchivePage'
import { demoTasks } from '../data/demo'
import type { Milestone, Project, Task } from '../types'

const createdAt = '2026-03-08T08:00:00+08:00'
const stage = (title: string, dueAt = ''): Milestone => ({
  id: 'milestone:d:' + title, title, dueAt, projectId: 'p', createdAt, status: '待完成',
})
const task = (title: string, deadline: string, phase = '提交'): Task => ({
  ...demoTasks[0], id: title, projectId: 'p', milestoneId: stage(phase).id, title, deadline, nextAction: title,
  status: '待开始', dependencies: [], dependencyIds: [], materials: [], riskFlags: [],
})
function show(milestones: Milestone[], tasks: Task[], eventTime?: string) {
  const project: Project = { id: 'p', title: '课程论文', sourceIds: [], taskIds: tasks.map(t => t.id),
    category: demoTasks[0].category, milestones, createdAt, updatedAt: createdAt }
  const html = renderToStaticMarkup(createElement(ArchivePage, {
    tasks, projects: [project], events: eventTime ? [{ id: 'evt', title: '课程讨论', description: '', projectId: 'p',
      evidenceIds: [], startAt: eventTime, endAt: null, needsConfirmation: false, createdAt, updatedAt: createdAt }] : [],
    workPackages: [], onExport: vi.fn(), onImport: vi.fn(), onClear: vi.fn(), onAddMilestone: vi.fn(), onToggleMilestone: vi.fn(),
  }))
  const excerpt = (label: string) => html.split(label)[1]?.split('</strong>')[0]?.replace(/<[^>]+>/gu, '').trim()
  return { html, excerpt }
}

describe('project archive reads only confirmed facts and preserves date precision', () => {
  it.each(['', '未知', '2026-02-29', '2026-02-30T12:00'])('does not throw or invent a stage date for %s', invalid => {
    const { html } = show([stage('选题', invalid), stage('结课', '2026-10-10')], [task('确定选题', invalid, '选题')])
    expect(html).toContain('时间待确认')
    expect(html).toContain('结课')
    expect(html).not.toContain('Invalid Date')
  })
  it.each([true, false])('uses earliest open deadline with either confirmation order (reverse %s)', reverse => {
    const tasks = [task('交初稿', '2026-09-05'), task('传附件', '2026-09-10'), task('上传终稿', '2026-09-15')]
    if (reverse) tasks.reverse()
    const { html, excerpt } = show([stage('提交', tasks[0].deadline)], tasks)
    expect(excerpt('最近截止')).toContain('9月5日')
    expect(excerpt('最近截止')).not.toMatch(/\d+:\d+/u)
    expect(html.match(/9月5日/gu)?.length).toBeGreaterThanOrEqual(2)
    expect(html).toContain('未注明时刻')
    expect(excerpt('下一步行动')).toBe('交初稿')
  })
  it('moves past completed work, skips an unknown date and does not leak another project', () => {
    const earlier = { ...task('交开题表', '2026-09-01'), status: '已完成' as const }
    const submissions = [earlier, task('上传报告', '2026-09-18T18:20'), task('核对封面', '', '核对'),
      { ...task('其他项目事项', '2026-09-03'), projectId: 'other' }]
    const original = structuredClone(submissions)
    const { html, excerpt } = show([stage('提交', earlier.deadline), stage('核对', '')], submissions)
    expect(excerpt('最近截止')).toContain('9月18日')
    expect(excerpt('最近截止')).toContain('18:20')
    expect(excerpt('当前阶段')).toBe('提交')
    expect(excerpt('下一步行动')).toBe('上传报告')
    expect(html).not.toContain('其他项目事项')
    expect(submissions).toEqual(original)
  })
  it('keeps the task date, an explicit objective and a reachable task with a missing package', () => {
    const member = { ...task('提交作品', '2026-09-11'), workPackageId: 'old-package' }
    const { html } = show([{ ...stage('提交', '2026-10-12'), objective: '自定义目标' }], [member])
    expect(html).toContain('自定义目标')
    expect(html).toContain('提交作品')
    expect(html).not.toContain('10月12日')
  })
  it('uses the specific clock before an untimed date and keeps a started task visible', () => {
    const tasks = [task('交报告', '2026-09-05'), task('传附件', '2026-09-05T18:21')]
    const { excerpt } = show([stage('提交', tasks[0].deadline)], tasks)
    expect(excerpt('最近截止')).toContain('18:21')
    expect(excerpt('下一步行动')).toBe('传附件')
  })
  it('respects pinning, snoozing and dependencies without moving the real deadline', () => {
    const tasks = [{ ...task('交报告', '2026-09-05'), dependencyIds: ['传附件'] },
      { ...task('交草稿', '2026-09-06'), snoozedUntil: '2099-01-01T10:00' }, task('传附件', '2026-09-10'),
      { ...task('上传原件', '2026-09-12'), pinnedUntil: '2099-01-01T10:00' }]
    const { excerpt } = show([stage('提交')], tasks)
    expect(excerpt('最近截止')).toContain('9月5日')
    expect(excerpt('下一步行动')).toBe('上传原件')
    expect(show([stage('提交')], tasks.slice(0, 3)).excerpt('下一步行动')).toBe('传附件')
  })
  it('keeps projects usable with no valid deadline, standalone tasks and no milestone', () => {
    const tasks = [{ ...task('准备演示', ''), milestoneId: undefined, nextAction: '准备材料' }]
    const { html, excerpt } = show([], tasks)
    expect(excerpt('最近截止')).toContain('待确认')
    expect(html).toContain('准备演示')
    expect(html).toContain('准备材料')
  })
  it.each(['2026-04-04', 'bad-date'])('keeps undated or date-only events safe in the archive (%s)', value => {
    const { html } = show([], [], value)
    const event = html.split('课程讨论')[1].split('</p>')[0]
    expect(event).toContain(value.includes('04') ? '4月4日' : '待确认')
    expect(event).not.toMatch(/\d+:\d+/u)
  })
  it('keeps a manual milestone with no task and a valid time', () => {
    const { html } = show([{ ...stage('教师咨询', '2026-04-08T17:20'), id: 'manual-1' }], [])
    expect(html).toContain('教师咨询')
    expect(html).toContain('17:20')
  })
  it('keeps later stages reachable rather than truncating after five', () => {
    const stages = Array.from({ length: 7 }, (_, index) => stage('第' + (index + 1) + '步', '2026-10-0' + (index + 1)))
    const { html } = show(stages, [])
    expect(html.match(/class="milestone-item/gu)).toHaveLength(7)
  })
})
