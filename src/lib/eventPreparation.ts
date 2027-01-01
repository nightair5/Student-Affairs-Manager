import { removedEventIds } from '../domain/v2/directEventRemoval'
import type { Event, Task, TimePoint, WorkspaceV8 } from '../domain/v2/types'
import { isBackground } from '../recognition/localActions'
import { tasksOf } from '../recognition/reviewFacts'
import type { TaskSuggestionV2 } from '../recognition/types'
import type { Task as DisplayTask } from '../types'
import { parseBusinessDateTime } from './timeSemantics'

export interface EventPreparation {
  taskIds: string[]
  notes: string[]
  pendingInstructions?: string[]
}

interface PreparationLink {
  originalTitles: ReadonlyMap<string, string>
  pendingInstructions?: string[]
  start?: Pick<TimePoint, 'normalizedValue' | 'timezone'>
  timezone: string
  notes: string[]
}

const unsuitable = /可选|自愿|如需|若|另行|另外|顺便|其他活动|不强制|会后|活动后|结束后|事后|下次|上一场|其他场次/u
const preparation = /^(?:报名|登记|提交|上交|递交|上传|填写|填报|完成|准备|打印|出示|携带|自带|带上?|带来|领取|签署|发送)$/u
const registration = /^(?:提交|上交|递交|上传|填写|填报|完成|进行|办理)?(?:报名表单?|报名|报名信息|报名材料|参会回执|报名问卷|回执单?)$/u
const supplies = /^(?:学生证|校园卡|一卡通|身份证|有效证件|准考证|入场券|入场码|报名表|签到表|回执单|笔记本(?:电脑)?|电脑|记录本|纸笔|签字笔|中性笔|黑色签字笔|笔|水杯|雨伞)(?:原件|复印件)?$/u
const carry = /^(?:并|届时|当天|入场时|参会时|活动当天)?(?:请|需|须|务必|记得|别忘了)*(?:携带|出示|自带|带上?|带来|备好|准备)/u
const instruction = /^(?:并|届时|当天|入场时|参会时|活动当天)?(?:请|需|须|务必|记得)*(?:提前[零一二三四五六七八九十半两\d]+(?:分钟|小时)(?:到场|入场|签到|到达|集合)|凭.{1,16}(?:入场|签到)|准时(?:到场|入场|签到))$/u

function isDirective(text: string) {
  return text && !unsuitable.test(text) && !isBackground(text)
}

// A place or a date alone is never an event anchor. Find the unique clause
// containing the quoted action, even when a provider cites an entire sentence.
function anchor(clauses: string[], quotes: string[], matches: (text: string) => boolean) {
  const candidates = clauses.flatMap((text, index) => matches(text)
    && quotes.some(quote => quote.includes(text) || (text.includes(quote) && matches(quote))) ? [index] : [])
  const [index] = candidates
  return candidates.length === 1 && isDirective(clauses[index]) && !/^[？?]$/u.test(clauses[index + 1]) ? index : -1
}

function namesEvent(text: string, name: string, task: TaskSuggestionV2) {
  const action = text.slice(text.indexOf(task.actionVerb) + task.actionVerb.length)
    .replace(/^(?:参加|本次活动的|本次|本场)/u, '')
  return (action.startsWith(name) && /^(?:的)?(?:报名|参会|回执|问卷|材料|讲稿|发言稿|演示稿|申请表|签到表|入场证|门票|$)/u.test(action.slice(name.length)))
    || text.includes('参加' + name + '的同学') || text.includes('参加' + name + '的学生')
}

// Only follow an uninterrupted list of instructions for attending the
// activity. “准备英语作业” is independent, even when it follows a comma.
function attendanceDetails(clauses: string[], at: number, allTasks: TaskSuggestionV2[], quotes: string[]) {
  const items = new Set<number>()
  const notes = new Set<string>()
  for (let pos = at + 2; pos < clauses.length && pos <= at + 8; pos += 2) {
    const text = clauses[pos]
    if (!/^[，,；;。\n]$/u.test(clauses[pos - 1]) || !isDirective(text) || text.length > 60
      || /^[？?]$/u.test(clauses[pos + 1])) break
    const material = carry.test(text) && text.replace(carry, '').split(/[、和及与]/u).every(name => supplies.test(name))
    const cited = /^(?:请)?(?:记得|别忘了)/u.test(text) && quotes.includes(text)
      && /(?:表|单|卡|证|文件|材料|稿|记录本|件)$/u.test(text) && !/[:：]|[年月日号点]|地点|地址|链接/u.test(text)
    if (!material && !instruction.test(text) && !cited) break
    if (material) items.add(pos)
    // A declined, cancelled or pending task must not resurface as a note.
    if (!allTasks.some(task => text.includes(task.actionObject) || text.includes(task.actionVerb))) notes.add(text)
  }
  return { items, notes: [...notes] }
}

function tooLate(due: string, { start, timezone }: PreparationLink) {
  if (!due || !start?.normalizedValue) return false
  const a = parseBusinessDateTime(due, timezone)
  const b = parseBusinessDateTime(start.normalizedValue, start.timezone ?? undefined)
  return a && b ? a > b : due.slice(0, 10) > start.normalizedValue.slice(0, 10)
}

// Use the same effective deadline as the task editor, including a manual
// override on a shared time point. An edit changes membership, never ownership.
export function currentPreparations(
  links: ReadonlyMap<string, PreparationLink>, tasks: readonly Pick<DisplayTask, 'id' | 'title' | 'deadline'>[],
) {
  const byId = new Map(tasks.map(task => [task.id, task]))
  const groups = new Map<string, EventPreparation>()
  for (const [id, link] of links) {
    const taskIds: string[] = []
    for (const [taskId, title] of link.originalTitles) {
      const task = byId.get(taskId)
      if (task && task.title === title && !tooLate(task.deadline, link)) taskIds.push(taskId)
    }
    if (taskIds.length || link.notes.length || link.pendingInstructions?.length) {
      groups.set(id, { taskIds, notes: link.notes, ...(link.pendingInstructions?.length
        ? { pendingInstructions: link.pendingInstructions } : {}) })
    }
  }
  return groups
}

// Projection only. Pair existing facts through accepted citations from the same
// draft and source version. Never transfer a preparation to another activity
// just because the original one was removed or left in a draft.
export function preparationLinks(workspace: WorkspaceV8) {
  const groups = new Map<string, PreparationLink>()
  const removed = removedEventIds(workspace)
  const tasks = new Map(workspace.tasks.map(item => [item.id, item]))
  const events = new Map(workspace.events.map(item => [item.id, item]))
  const refs = new Map(workspace.evidenceRefs.map(item => [item.id, item]))
  const runs = new Map(workspace.recognitionRuns.map(item => [item.id, item]))
  const versions = new Map(workspace.sourceVersions.map(item => [item.id, item]))
  const current = new Map(workspace.sources.map(item => [item.id, item.currentVersionId]))
  const points = new Map(workspace.timePoints.map(item => [item.id, item]))
  for (const draft of workspace.extractionDrafts) {
    const result = draft.result
    if (!result?.events.length || !['confirmed', 'partially_confirmed'].includes(draft.status)) continue
    const run = runs.get(draft.recognitionRunId)
    const version = run && versions.get(run.sourceVersionId)
    const source = version?.rawText
    if (!source || !version || run?.status !== 'succeeded' || current.get(version.sourceId) !== version.id
      || /取消|作废|撤销|改期|延期|暂停/u.test(source)) continue

    const accepted = new Set(draft.acceptedEntityTempIds.filter(id => !draft.rejectedEntityTempIds.includes(id)))
    const evidence = (item: Task | Event, tempId: string, ids: string[]) => {
      const stored = item.legacyData?.evidenceIds
      if (item.legacyData?.recognitionTempId !== tempId || !Array.isArray(stored) || !accepted.has(tempId)) return []
      return ids.flatMap(id => {
        const ref = refs.get('evidence:' + draft.id + ':' + id)
        return stored.includes(id) && ref?.sourceVersionId === version.id && ref.legacyData?.recognitionEvidenceId === id
          && ref.fieldPath !== 'milestone' && ref.quotedText && source.includes(ref.quotedText) ? [ref.quotedText] : []
      })
    }
    const allTasks = tasksOf(result)
    const single = result.events.length === 1
    const clauses = source.split(/([，,。；;！!？?\r\n])/u).map(part => part.trim())
    const names = result.events.map(event => event.title.replace(/^(?:参加|出席|参与|前往|举办|举行|召开)/u, ''))
    for (const [index, candidate] of result.events.entries()) {
      const event = events.get('event:' + draft.id + ':' + candidate.tempId)
      const name = names[index]
      if (!event || removed.has(event.id) || event.title !== candidate.title || name.length < 2
        || names.indexOf(name) !== names.lastIndexOf(name) || candidate.inferenceLevel !== 'explicit') continue
      const quotes = evidence(event, candidate.tempId, candidate.evidenceIds)
      const at = anchor(clauses, quotes, text => text.includes(name) && !text.includes(name + '报名')
        && !text.includes('报名参加' + name) && !text.includes('参加' + name + '的同学'))
      if (at < 0) continue
      const start = points.get(event.startTimePointId ?? '')
      const details = single ? attendanceDetails(clauses, at, allTasks, quotes) : null
      const originalTitles = new Map<string, string>()
      const pending = new Set<string>()
      for (const suggestion of allTasks) {
        const task = tasks.get('task:' + draft.id + ':' + suggestion.tempId)
        const { actionVerb, actionObject } = suggestion
        // The cloud result may link a carry instruction to an unresolved
        // prerequisite. Show only the exact source clause, separate from the
        // accepted checklist. Never reinstate a rejected or edited task.
        if (!task && details?.items.size && draft.status === 'partially_confirmed'
          && suggestion.inferenceLevel === 'explicit' && suggestion.selected === false
          && actionObject && actionVerb && !accepted.has(suggestion.tempId)
          && !draft.rejectedEntityTempIds.includes(suggestion.tempId)
          && result.ambiguities.some(note => note.id === 'prerequisite-' + suggestion.tempId.slice(0, 80)
            && note.field === '前置任务' && note.evidenceIds.some(id => suggestion.evidenceIds.includes(id)))) {
          const cited = result.evidence.filter(item => suggestion.evidenceIds.includes(item.id))
            .map(item => item.quotedText).filter((quote): quote is string => !!quote && source.includes(quote))
          const pos = anchor(clauses, cited, text => text.includes(actionVerb) && text.includes(actionObject))
          if (details.items.has(pos) && cited.some(quote => quote.includes(clauses[pos]))) pending.add(clauses[pos])
        }
        if (!task || task.status === 'cancelled' || !preparation.test(actionVerb)
          || suggestion.inferenceLevel !== 'explicit' || !actionObject || task.legacyData?.sourceId !== version.sourceId) continue
        const citations = evidence(task, suggestion.tempId, suggestion.evidenceIds)
        const pos = anchor(clauses, citations, text => text.includes(actionVerb) && text.includes(actionObject))
        if (pos < 0) continue
        const text = clauses[pos]
        const linked = names.filter(topic => namesEvent(text, topic, suggestion))
        const adjacent = single && Math.abs(pos - at) === 2 && /^[，,]$/u.test(clauses[(pos + at) / 2])
          && registration.test(text.slice(text.indexOf(actionVerb)))
        const connected = linked.length ? linked.length === 1 && linked[0] === name : adjacent || details?.items.has(pos)
        if (connected) originalTitles.set(task.id, suggestion.title)
      }
      const notes = details?.notes ?? []
      if (originalTitles.size || notes.length || pending.size) {
        groups.set(event.id, {
          originalTitles, notes, start, timezone: workspace.settings.defaultTimezone,
          ...(pending.size ? { pendingInstructions: [...pending] } : {}),
        })
      }
    }
  }
  return groups
}
