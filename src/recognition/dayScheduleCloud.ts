import type { ExtractionDraft } from '../types'
import { extractLocalTimes } from './localTime'
import { isDeadline, tasksOf } from './reviewFacts'
import { isRecognitionResult } from './schema'
import type { RecognitionResult } from './types'
import { dailyHeadingScope } from './uncertainFacts'

// A cloud response may cite the entire first clause as the heading. Match
// the source again, independently of the model's ordering and guessed dates.
// Only the clock is returned for preview. Leave every stored quote intact.
export function cloudDaySchedule(draft: ExtractionDraft, result: RecognitionResult, source: string) {
  if (result.modelName !== 'deepseek-v4-flash' || !isRecognitionResult(result)
    || draft.status !== '待确认' || draft.workflowStatus !== 'needs_review'
    || result.events.length || result.conflicts.length || !result.sourceSummary.requiresAction) return
  const text = source.trim().replace(/。$/u, '')
  const lines = text.split(/[，,；;]/u).map(line => line.trim())
  const dayLabel = text.match(/^([1-9]|0[1-9]|[12]\d|3[01])[日号]/u)?.[0]
  const tasks = tasksOf(result)
  if (!dayLabel || lines.length < 2 || tasks.length !== lines.length || result.timePoints.length !== lines.length
    || draft.items.length !== lines.length || new Set(draft.items.map(item => item.id)).size !== draft.items.length
    || /[年月周跨昨翌凌晨夜时]|明天|次日|隔日|当日后|次天|后天|星期|[一二三四五六七八九十\d]+[日号]|[。！？!?\r\n]|UTC|GMT|美东|美西/iu.test(text.slice(dayLabel.length))
    || /另行|暂定|左右|更正|调整|取消|推迟|延期|改为|改至|若|如果|如需|仅限|自愿|可选|无需|不必|之后|以后|之前再/u.test(text)) return
  const reference = new Date(result.createdAt)
  const timezone = 'Asia/Shanghai'
  const ids = [...tasks, ...result.timePoints, ...result.materials].map(row => row.tempId)
  const refs = new Map(result.evidence.map(e => [e.id, e]))
  if (!Number.isFinite(reference.getTime()) || new Set(ids).size !== ids.length || refs.size !== result.evidence.length
    || result.evidence.some(ref => !ref.quote || ref.quotedText !== ref.quote || !source.includes(ref.quote))
    || result.materials.some(material => material.relatedTaskTempIds.length !== 1
      || !tasks.some(t => t.tempId === material.relatedTaskTempIds[0]))
    || result.ambiguities.some(note => !/^(?:日期|日程日期|月份|截止时间|时间|上传渠道|提交渠道)$/u.test(note.field)
      || !note.evidenceIds.length || note.evidenceIds.some(id => !refs.has(id)))) return
  const questions = result.ambiguities.filter(note => !note.field.endsWith('渠道'))
  if (questions.length !== lines.length) return
  const scope = dailyHeadingScope()
  const seen = new Set<string>()
  const items = []
  let heading = ''
  let previous = -1
  for (const [index, line] of lines.entries()) {
    const clocks = scope(line, extractLocalTimes(line, reference, timezone), index ? '，' : '')
    const clock = clocks[0]
    if (clocks.length !== 1 || !clock.calendarEvidence || !clock.hasClock || clock.hasDate) return
    if (!index) heading = clock.calendarEvidence
    if (clock.calendarEvidence !== heading || line.slice(index ? 0 : heading.length, clock.start).trim()) return
    const parts = /^([01]?\d|2[0-3])[:：]([0-5]\d)$/u.exec(clock.rawText)
    if (!parts) return
    const minutes = Number(parts[1]) * 60 + Number(parts[2])
    if (minutes <= previous) return
    previous = minutes
    const clause = line.slice(clock.start)
    const tail = line.slice(clock.end).trim().replace(/^(?:之前|前)?\s*/u, '')
    if (!/^(?:领取|拿|找|提交|上传|传|填写|填报|打印|交|递交|报名|登记|完成|办理|签署|签字|发送)[\p{Script=Han}A-Za-z]+$/u.test(tail)) return
    const rows = tasks.filter(t => t.evidenceIds.some(id => refs.get(id)?.quote === line)
      && [tail, tail.replace(/^拿/u, '领取').replace(/^传/u, '上传')].includes(t.title))
    const [task] = rows
    if (rows.length !== 1 || seen.has(task.tempId) || task.parentTempId || task.inferenceLevel !== 'explicit'
      || task.evidenceIds.some(id => !refs.has(id))
      || !task.title.startsWith(task.actionVerb) || !task.actionObject.trim()
      || (!task.title.includes(task.actionObject) && !(task.title === task.actionVerb
        && tasks.some(t => task.dependencyTempIds.includes(t.tempId) && t.actionObject === task.actionObject)))
      || task.selected !== true || task.confidence < 0.55 || task.timePointTempIds.length !== 1
      || task.dependencyTempIds.some(id => !seen.has(id))) return
    const point = result.timePoints.find(p => p.tempId === task.timePointTempIds[0])
    if (!point || !isDeadline(point) || point.relatedTaskTempIds.length !== 1 || point.relatedTaskTempIds[0] !== task.tempId
      || point.precision !== 'vague' || point.isAllDay || point.normalizedValue !== null || point.selected !== false
      || !point.needsConfirmation || point.confidence < 0.55 || point.timezone !== timezone
      || ![line, clause, clock.rawText, clock.rawText + (clause.startsWith(clock.rawText + '前') ? '前' : '')].includes(point.rawText)
      || [...task.materialTempIds, ...point.relatedMaterialTempIds].some(id =>
        !result.materials.some(m => m.tempId === id && m.relatedTaskTempIds[0] === task.tempId))
      || !point.evidenceIds.some(id => task.evidenceIds.includes(id) && refs.get(id)?.quote === line)
      || !point.evidenceIds.some(id => refs.get(id)?.quote === lines[0])
      || point.evidenceIds.some(id => ![line, lines[0]].includes(refs.get(id)?.quote ?? ''))
      || !questions.some(q => q.message === '原文只写了“' + dayLabel + '”，请核对“' + point.rawText + '”对应的月份。'
        && q.evidenceIds.some(id => point.evidenceIds.includes(id) && refs.get(id)?.quote === line))) return
    const entries = draft.items.filter(item => item.suggestion.id === task.tempId)
    const [item] = entries
    if (entries.length !== 1 || item.status !== '待确认' || !item.selected || item.suggestion.deadline
      || item.history?.length || item.suggestion.title !== task.title) return
    seen.add(task.tempId)
    items.push({ itemId: item.id, pointId: point.tempId, title: task.title, rawText: clock.rawText })
  }
  return { heading, day: Number.parseInt(dayLabel, 10), timezone, items }
}
