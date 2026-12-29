import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Source, Task } from '../types'
import { TaskDetailPanel } from './TaskDetailPanel'

const now = '2027-01-03T08:00:00+08:00'
const excerpt = '请于1月29日17点前在教务系统上传课程海报'
const source: Source = {
  id: 'notice', title: '匿名通知', type: 'text', createdAt: now, extractionStatus: '已确认',
  rawText: '课程汇报。' + excerpt + '。', contentPreview: '课程汇报。',
}

function detail(description: string, sources: Source[] = [source], sourceIds = ['notice'], history: Task['history'] = []) {
  const task: Task = {
    id: 'confirmed', title: '上传研究计划书', category: '课程', status: '待开始',
    deadline: '2027-01-29T17:00:00+08:00', estimatedMinutes: 30, nextAction: '上传研究计划书',
    description, priority: '中', riskFlags: [], materials: [{ name: '研究计划书', id: 'file', done: false }],
    dependencies: [], reminders: [], sourceIds, priorityReason: '已确认', createdAt: now, updatedAt: now, history,
  }
  const html = renderToStaticMarkup(createElement(TaskDetailPanel, {
    task, sources, onClose: vi.fn(), onComplete: vi.fn(), onUpdate: vi.fn(),
    notificationPermission: 'unsupported', onRequestNotificationPermission: vi.fn(),
  }))
  const start = html.indexOf('下一步动作')
  const end = html.indexOf('材料清单')
  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  const action = html.slice(start, html.indexOf('</section>', start))
  expect(action).toContain('上传研究计划书')
  return { action, context: html.slice(start + action.length, end), html }
}

describe('任务说明与当前动作分开', () => {
  it.each([
    source,
    { ...source, rawText: undefined, content: excerpt },
    { ...source, rawText: undefined, contentPreview: excerpt },
  ])('来源中能逐字核实的说明标注原文摘录', linked => {
    const { action, context, html } = detail(excerpt, [linked])
    expect(action).not.toContain('课程海报')
    expect(context).toContain('原文摘录')
    expect(context).toContain(excerpt)
    expect(html).toContain('来源依据')
    expect(html).toContain('匿名通知')
    expect(html).toContain('研究计划书状态')
  })

  it('已修改或只在无关来源中出现的内容保留为任务说明，不用旧预览代替原文', () => {
    const text = '线下提交两份纸质计划书'
    const { context } = detail(text, [{ ...source, contentPreview: text }, { ...source, id: 'other', rawText: text }])
    expect(context).toContain('任务说明')
    expect(context).toContain(text)
    expect(context).not.toContain('原文摘录')
  })

  it('没有来源的手动说明保留换行和标点，空说明不显示空标题', () => {
    const text = '先核对姓名\n再检查 <PDF> 文件'
    const { context } = detail(text, [], [])
    expect(context).toContain('任务说明')
    expect(context).toContain('先核对姓名\n再检查 &lt;PDF&gt; 文件')
    expect(detail('   ').context).not.toMatch(/任务说明|原文摘录/u)
  })

  it('有关联但来源未读到时不冒称为手动创建', () => {
    const { html } = detail(excerpt, [])
    expect(html).not.toContain('这是手动创建的任务')
    expect(html).toContain('暂时找不到关联的来源')
  })
})

it('显示可读的创建、清空与材料状态记录，保留普通用户输入', () => {
  const { html } = detail(excerpt, [source], ['notice'], [
    { id: 'a', actor: 'user', entityType: 'task', entityId: 'confirmed', action: 'created',
      field: 'created', before: 'null', after: '{"id":"confirmed"}', changedAt: now },
    { id: 'b', actor: 'user', entityType: 'material', entityId: 'file', action: 'material_status_changed',
      field: '材料状态 · 研究计划书', before: 'missing', after: 'ready', changedAt: now },
    { id: 'c', actor: 'user', field: '任务说明', before: 'ready', after: '', changedAt: now },
  ])
  expect(html).toContain('创建任务')
  expect(html).toContain('缺失 → 已准备')
  expect(html).toContain('ready → 已清空')
  expect(html).not.toContain('null →')
})
