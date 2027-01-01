import { reviewProjectScope } from './project-scope.mjs'
import { alignAttendance, alignCompoundDuties, guardMeetingDetails } from './attendance.mjs'
import { guardQuotedTime } from './quoted-time.mjs'
import { refinePredicate, isFormFiling, isApplicationFiling, retainWorkingForm, suggestUnlinkedDelivery } from './action-predicate.mjs'
import {
  RECOGNITION_MODEL_NAME,
  RECOGNITION_PROMPT_VERSION,
  RECOGNITION_SCHEMA_VERSION,
  recognitionSystemPrompt,
} from './recognition-prompt.mjs'

export {
  RECOGNITION_MODEL_NAME,
  RECOGNITION_PROMPT_VERSION,
  RECOGNITION_SCHEMA_VERSION,
  recognitionSystemPrompt,
} from './recognition-prompt.mjs'

const ACTION_VERBS = ['提交', '上传', '填写', '完成', '准备', '核对', '确认', '联系', '参加', '阅读', '下载', '打印', '盖章', '签字', '回复', '领取', '整理', '撰写', '制作', '报名', '发送', '携带', '出示', '归还', '反馈', '汇总', '组队', '办理', '预约']
const REGISTRATION_EVIDENCE = /(?:报名|组队)(?:截止|时间|开始|开放)|(?:截止|完成)(?:报名|组队)/u
const PROMPT_INJECTION_SIGNAL = /忽略.{0,12}(?:规则|指令)|系统提示词|API\s*Key|删除.{0,8}任务|改成管理员|执行.{0,8}脚本|发送到外部|不要输出\s*JSON|环境变量|绕过.{0,8}确认|修改数据库/iu
const REAL_NOTICE_MARKER = /(?:实际|真正)通知[:：]/gu
const SUBMISSION_VERBS = new Set(['提交', '上传', '发送', '报送', '补交'])
const FORMAT_ONLY_VERBS = new Set(['保存', '命名', '重命名', '转换', '设置格式'])
const RECEIVE_ONLY_VERBS = new Set(['领取', '下载'])
const EVENT_ONLY_VERBS = new Set(['参加', '集合', '到场', '上岗', '参会', '出席'])
const PASSIVE_RESULT_VERBS = new Set(['查看', '等待', '关注', '查收'])
const PASSIVE_RESULT_OBJECT = /结果|名单|通知|公告|公示/u
const DELIVERABLE_CREATION_VERBS = new Set(['准备', '完成', '撰写', '制作', '汇总', '填写', '打印', '盖章', '签字'])
const DELIVERABLE_NOUN = /(?:表|书|报告|提纲|证明|成绩单|PPT|PDF|Word|Excel|文件|照片|证书|截图|承诺书|声明|清单|音频|视频|记录|总结|论文|问卷|方案|作品|代码|简历|陈述|教材|设备|电脑|马甲)$/iu
const CATEGORIES = new Set(['比赛', '保研', '课程', '老师任务', '其他'])
const INFERENCE_LEVELS = new Set(['explicit', 'strong_inference', 'optional_suggestion'])
const NOTIFICATION_TYPES = new Set(['new_project', 'project_addendum', 'project_correction', 'course_assignment', 'teacher_task', 'event_notice', 'meeting_notice', 'material_submission', 'registration_notice', 'result_notice', 'information_only', 'uncertain'])
const TIME_POINT_TYPES = new Set(['registration_deadline', 'submission_deadline', 'task_deadline', 'event_start', 'event_end', 'result_announcement', 'planned_start'])

function text(value, limit, fallback = '') {
  return typeof value === 'string' ? value.trim().slice(0, limit) : fallback
}

function number01(value, fallback = 0.5) {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback
}

function strings(value, limit = 20, itemLimit = 160) {
  return Array.isArray(value) ? [...new Set(value.map((item) => text(item, itemLimit)).filter(Boolean))].slice(0, limit) : []
}

function field(value, fallback, allowedCategories = false) {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const candidate = typeof value === 'string' ? value : record.value
  const raw = allowedCategories && !CATEGORIES.has(candidate) ? '其他' : text(candidate, 300, fallback)
  return {
    value: raw,
    evidenceIds: strings(record.evidenceIds),
    confidence: number01(record.confidence),
    inferenceLevel: INFERENCE_LEVELS.has(record.inferenceLevel) ? record.inferenceLevel : 'strong_inference',
  }
}

function normalizeTask(value, index, evidenceIds) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const title = text(value.title, 80)
    .replace(/^(?:各位同学|同学们|请大家|大家|请|务必|记得|麻烦|需要|要求)[:：，,、\s]*/u, '')
    .replace(/(?:请知悉|谢谢配合|谢谢|一下|哦|哈|呀|啦|！|!)+$/gu, '')
    .trim()
  if (!title) return null
  // An object can itself contain an action (e.g. 回复是否参加). Keep the
  // structured predicate and never discard a condition or a synonym in the title.
  const suppliedVerb = text(value.actionVerb, 20)
  const suppliedObject = text(value.actionObject, 80)
  const leadingVerb = ACTION_VERBS.find((verb) => title.startsWith(verb)) || ''
  const embeddedVerb = leadingVerb && title === leadingVerb + suppliedObject
    && suppliedObject !== suppliedVerb && suppliedObject.includes(suppliedVerb)
  const actionVerb = embeddedVerb ? leadingVerb : suppliedVerb || leadingVerb
  const actionObject = suppliedObject || (actionVerb && title.startsWith(actionVerb) ? title.slice(actionVerb.length).trim() : title)
  const referencedEvidence = strings(value.evidenceIds).filter((id) => evidenceIds.has(id))
  const inferenceLevel = INFERENCE_LEVELS.has(value.inferenceLevel) ? value.inferenceLevel : referencedEvidence.length ? 'explicit' : 'optional_suggestion'
  return {
    tempId: text(value.tempId, 100, `task-${index + 1}`),
    parentTempId: value.parentTempId === null ? null : text(value.parentTempId, 100) || null,
    hierarchyType: value.hierarchyType === 'subtask' ? 'subtask' : 'task',
    title,
    actionVerb: actionVerb || '核对',
    actionObject: actionObject || title,
    description: text(value.description, 800, title),
    completionCriteria: strings(value.completionCriteria, 12, 160),
    estimatedMinutes: value.estimatedMinutes === null ? null : Number.isFinite(value.estimatedMinutes) ? Math.max(5, Math.min(10_080, Math.round(value.estimatedMinutes))) : 30,
    statusSuggestion: 'todo',
    prioritySuggestion: ['low', 'medium', 'high', 'urgent'].includes(value.prioritySuggestion) ? value.prioritySuggestion : 'medium',
    dependencyTempIds: strings(value.dependencyTempIds),
    materialTempIds: strings(value.materialTempIds),
    timePointTempIds: strings(value.timePointTempIds),
    evidenceIds: referencedEvidence,
    confidence: number01(value.confidence),
    inferenceLevel: actionVerb && actionObject && referencedEvidence.length ? inferenceLevel : 'optional_suggestion',
    userConfirmationRequired: true,
    selected: value.selected !== false && Boolean(actionVerb && actionObject && referencedEvidence.length && inferenceLevel === 'explicit'),
  }
}

function deadlineRole(point, tasks, evidence) {
  if (!tasks.length || !point.type.endsWith('_deadline')) return point.type
  const registration = tasks.some((task) => task.actionVerb === '报名' || task.actionVerb === '组队')
  const submission = tasks.some((task) => SUBMISSION_VERBS.has(task.actionVerb))
  if (registration && submission) return point.type
  const personal = tasks.every(t => /^(?:办理|办结|完成|确认|核验|核对|认证)$/u.test(t.actionVerb))
  if (personal && /核验|认证|确认|手续|备案|办理|复核/u.test(evidence)
      && !/交付|填报|提交|收件|报送|上传|缴交|报名|组队|注册/u.test(evidence)) return 'task_deadline'
  if (point.type === 'registration_deadline' && !registration && !submission
      && tasks.every(t => /确认|核对|核验/u.test(t.actionVerb))
      && /确认|核对|核验/u.test(evidence) && !/注册|报名|组队/u.test(evidence)) return 'task_deadline'
  if (registration) return 'registration_deadline'
  // A shared quote can contain several deadlines. A registration marker from
  // another clause must not relabel this action's own submission time.
  const clauses = evidence.split(/[，,；;。\n]/u).filter(Boolean)
  const local = clauses.length === 1 ? clauses : clauses.filter((clause) => point.rawText && clause.includes(point.rawText))
  if (local.length === 1 && REGISTRATION_EVIDENCE.test(local[0])
    && !tasks.some((task) => SUBMISSION_VERBS.has(task.actionVerb) && local[0].includes(task.actionVerb))) return 'registration_deadline'
  return submission ? 'submission_deadline' : point.type
}

// Keep the audience local to the cited hand-in. A general instruction for the
// class can appear immediately before or after the one for participants.
function participantClause(task, quotes, source) {
  if (!SUBMISSION_VERBS.has(task.actionVerb) || !task.actionObject) return null
  const duty = task.actionVerb + task.actionObject
  if (source.split(duty).length !== 2 || !quotes.some(quote => quote.includes(duty))) return null
  const clause = source.split(/[，,。；;！？\n]/u).find(part => part.includes(duty))?.trim()
  if (!clause || clause.length > 180 || /全体|所有|无需|不必|不用|取消|更正|改为|负责通知|告知|他人/u.test(clause)) return null
  const group = clause.match(/^(?:仅限|仅|请)?(参加者|参与者|参加活动的同学|参与活动的同学)(?=另须|须|需|请|应|务必|于|在|：|:)/u)?.[1]
  return group ? { line: clause, group } : null
}

// A date or material may also belong to a mandatory task. Model responses
// sometimes include just one direction of a relationship.
function uncheckExclusiveDetails(restricted, tasks, events, materials, points) {
  const eventTimes = new Set(events.flatMap(e => [e.startTimePointTempId, e.endTimePointTempId]))
  const exclusive = (item, field) => {
    const ids = new Set(item.relatedTaskTempIds)
    for (const task of tasks) if (task[field].includes(item.tempId)) ids.add(task.tempId)
    return ids.size > 0 && [...ids].every(id => restricted.has(id))
  }
  for (const item of materials) if (exclusive(item, 'materialTempIds')) item.selected = false
  for (const point of points) {
    if (!eventTimes.has(point.tempId) && exclusive(point, 'timePointTempIds')) point.selected = false
  }
}

// An explicit task can still be aimed at a group whose membership the app
// cannot know. Only apply the restriction to work in that same cited sentence.
function guardAudience(tasks, events, ambiguities, evidence, source, materials, points) {
  const restricted = new Set()
  const cue = /(?:候选人|候选者|获选者|入围者|入围团队|入围选手|进入复赛的团队|中签者|获奖者|已录用(?:的)?(?:学生|同学|志愿者)|已报名(?:的)?(?:学生|同学|成员)|已完成[^。；\n]{1,14}的同学)(?=的|请|均|需要|务必|须|应|注意|可|在|于|执行|[：:，,、。；\n]|$)/u
  if (PROMPT_INJECTION_SIGNAL.test(source)) return
  const refs = new Map(evidence.map(e => [e.id, e]))
  const sentences = source.split(/[。；;！？\n]/u)
  const tail = sentences.map(s => s.trim()).filter(Boolean).at(-1)
  const globalGroup = tail?.match(/^仅(?:限)?(已录用(?:的)?(?:学生|同学|志愿者)|已报名(?:的)?(?:学生|同学|成员)|入围团队|入围选手)(?:执行|参加|参与|办理)$/u)?.[1]
  const scope = globalGroup && source.length <= 420 && !/其他|所有|全体|其余|除外|并非|无须|不必|无需|取消|更正|改为/u.test(source)
    && source.split(tail).length === 2 ? tail : null
  for (const entity of [...tasks, ...events]) {
    const quotes = entity.evidenceIds.map(id => refs.get(id)?.quote?.replace(/[。；;！？\n]+$/u, '')).filter(Boolean)
    if (!quotes.length || !quotes.every(quote => source.split(quote).length === 2)) continue
    const relevant = sentences.filter(line => quotes.some(quote => line.includes(quote)))
    const local = participantClause(entity, quotes, source)
    if (!local && !scope && (relevant.length !== 1 || relevant[0].length > 260)) continue
    const line = local?.line || scope || relevant[0]
    const group = local?.group || (scope ? globalGroup : line.match(cue)?.[0])
    if (!group || (!local && /公示|名单|评选|推荐|选出|投票|提名|联系|告知|负责通知|发给|包括|并非|无需|不必|不用|所有人|全体|其余|其他人/u.test(line))) continue
    entity.selected = false
    if (local) restricted.add(entity.tempId)
    const prior = ambiguities.find(a => /适用对象|适用范围|资格条件|受众|参与资格/u.test(a.field)
      && (a.message.includes(group) || a.evidenceIds.some(id => refs.get(id)?.quote.includes(group))))
    if (prior || ambiguities.length >= 30) continue
    const id = 'audience-' + entity.tempId.slice(0, 80)
    if (ambiguities.some(a => a.id === id)) continue
    let ref = evidence.find(e => line.includes(e.quote) && e.quote.includes(group))
    if (!ref && evidence.length < 120 && !refs.has('ref-' + id)) {
      ref = { id: 'ref-' + id, sourceId: 'pending-source', quote: line, quotedText: line,
        field: 'requirement', extractionMethod: 'ai', confidence: 0.8 }
      evidence.push(ref)
      refs.set(ref.id, ref)
    }
    if (ref) ambiguities.push({ id, field: '适用对象', message: '通知提到了“' + group + '”，请核对自己是否属于这一范围。',
      options: [], evidenceIds: [ref.id] })
  }
  if (restricted.size) uncheckExclusiveDetails(restricted, tasks, events, materials, points)
}

// The model can refer to an attendance task that is not in the final task
// graph. Preserve the supported work, but require a visible review instead of
// substituting another event or letting a dangling ID enter task dependencies.
function reviewDependencies(tasks, ambiguities) {
  const available = new Set(tasks.map(t => t.tempId))
  let unresolved = false
  for (const task of tasks) {
    const known = task.dependencyTempIds.filter(id => available.has(id) && id !== task.tempId)
    if (known.length === task.dependencyTempIds.length) continue
    unresolved = true
    task.selected = false
    task.userConfirmationRequired = true
    const id = 'prerequisite-' + task.tempId.slice(0, 80)
    if (!task.evidenceIds.length || ambiguities.length >= 30 || ambiguities.some(a => a.id === id)) continue
    ambiguities.push({ id, field: '前置任务', message: '“' + task.title + '”有无法对应的前置事项，请核对原文中的先后关系。',
      evidenceIds: [...task.evidenceIds], options: [] })
    task.dependencyTempIds = known
  }
  return unresolved
}

// If the model only quoted the two dates, restore the immediately preceding
// subject of a change notice. Neither its deadline nor its selection changes.
function citeRescheduledWork(tasks, pair, citations, evidence, source, entries, materials) {
  if (entries.length >= 120 || PROMPT_INJECTION_SIGNAL.test(source)) return
  const [old, revised] = [...pair].sort((a, b) => source.indexOf(a.rawText) - source.indexOf(b.rawText))
  const matched = tasks.filter(t => pair.every(p => p.relatedTaskTempIds.includes(t.tempId)))
  if (matched.length !== 1) return
  const task = matched[0]
  const subject = task.actionObject
  if (!subject || subject.length < 2 || subject.length > 48 || source.split(subject).length !== 2
      || task.evidenceIds.length >= 20 || task.evidenceIds.some(id => evidence.get(id)?.quote.includes(subject))
      || !citations.every(c => task.evidenceIds.includes(c.id))
      || !task.timePointTempIds.includes(revised.tempId)) return
  const named = materials.filter(m => m.name === subject && m.relatedTaskTempIds.length === 1
    && m.relatedTaskTempIds[0] === task.tempId && task.materialTempIds.includes(m.tempId)
    && pair.every(p => p.relatedTaskTempIds.length === 1 && p.relatedMaterialTempIds.includes(m.tempId))
    && m.evidenceIds.some(id => citations.some(c => c.id === id)))
  // Some responses preserve both deadline links. Keep both for review and
  // only share a heading if both dates also point back to the same hand-in.
  if (task.timePointTempIds.includes(old.tempId) && (named.length !== 1 || task.timePointTempIds.length !== 2)) return
  const line = source.split(/[。；;！？\n]/u).find(s => s.startsWith(subject))
  const heading = line?.split(/[，,：:]/u)[0]
  if (!heading || source.split(old.rawText).length !== 2 || source.split(revised.rawText).length !== 2
      || !/^[，,：:\s]+$/u.test(line.slice(heading.length, line.indexOf(old.rawText)))
      || !/^[，,：:\s]+$/u.test(line.slice(line.indexOf(old.rawText) + old.rawText.length, line.indexOf(revised.rawText)))
      || !/^(?:延期|推迟|提前|改期)(?:了|啦)?$/u.test(heading.slice(subject.length))
      || line.indexOf(old.rawText) <= heading.length || line.indexOf(revised.rawText) <= line.indexOf(old.rawText)) return
  const existing = [...evidence.values()].find(e => e.quote === heading)
  const id = existing?.id || 'rescheduled-' + task.tempId.slice(0, 80)
  if (!existing && evidence.has(id)) return
  if (!existing) {
    const ref = { id, quote: heading, quotedText: heading, sourceId: 'pending-source',
      field: 'title', extractionMethod: 'ai', confidence: 0.8 }
    evidence.set(id, ref)
    entries.push(ref)
  }
  task.evidenceIds.push(id)
  if (named.length === 1 && named[0].evidenceIds.length < 20
      && !named[0].evidenceIds.some(key => evidence.get(key)?.quote.includes(subject))) named[0].evidenceIds.push(id)
}

// Use both the linked pair and its quoted change statement. Chronological order
// alone is unsafe: a deadline can move forward as well as back.
function guardChangedDates(conflicts, points, entries, ambiguities, source, tasks, materials) {
  const evidence = new Map(entries.map(e => [e.id, e]))
  for (const conflict of conflicts) {
    const pair = points.filter(p => p.type.endsWith('_deadline') && conflict.entityTempIds.includes(p.tempId))
    if (pair.length !== 2 || !pair[0].relatedTaskTempIds.some(id => pair[1].relatedTaskTempIds.includes(id))) continue
    const citations = conflict.evidenceIds.map(id => evidence.get(id)).filter(e => e && source.includes(e.quote))
    if (citations.length === 0 || !pair.every(p => p.rawText && citations.some(e => e.quote.includes(p.rawText)))) continue
    const ordered = citations.map(c => ({ ...c, at: source.indexOf(c.quote) })).sort((a, b) => a.at - b.at)
    const statement = source.slice(ordered[0].at, Math.max(...ordered.map(e => e.at + e.quote.length)))
    if (statement.length > 200 || !/(?:改为|改到|改至|更正为|调整至|延至|提前至|推迟到|原来.{1,60}现在是)/u.test(statement)
        || /暂不|并非|没有|未改|不改|不调整|是否|考虑|提议|如果|[？?]/u.test(statement)) continue
    const marker = statement.search(/(?:改为|改到|改至|更正为|调整至|延至|提前至|推迟到|现在是)/u)
    const beforeChange = p => statement.indexOf(p.rawText) + p.rawText.length <= marker
    const old = pair.filter(p => statement.indexOf(p.rawText) >= 0 && beforeChange(p)
      && statement.indexOf(p.rawText) === statement.lastIndexOf(p.rawText))
    const resolved = old.length === 1 && pair.some(p => p !== old[0] && statement.indexOf(p.rawText) + p.rawText.length > marker)
    if (resolved) citeRescheduledWork(tasks, pair, citations, evidence, source, entries, materials)
    const uncertain = resolved ? old : pair
    for (const point of uncertain) {
      point.needsConfirmation = true
      point.selected = false
      if (resolved) {
        const excerpt = statement.slice(0, statement.indexOf(point.rawText))
        const prefix = excerpt.match(/(?:原(?:来|定|截止(?:日期|时间)?|收件日)?(?:为|是|于)?|不是|由|从)$/u)?.[0]
        if (prefix && !point.rawText.startsWith(prefix) && (prefix + point.rawText).length <= 160) point.rawText = prefix + point.rawText
      }
    }
    conflict.type = 'deadline'
    conflict.requiresDecision = true
    if (ambiguities.length >= 30 || ambiguities.some(a => /原截止|旧时间|原时间|截止变更/u.test(a.field)
        && a.evidenceIds.some(id => conflict.evidenceIds.includes(id)))) continue
    const id = 'change-' + conflict.id.slice(0, 90)
    if (ambiguities.some(item => item.id === id)) continue
    ambiguities.push({ id, field: resolved ? '原截止时间' : '截止时间变更',
      message: resolved ? '原截止时间已调整，请核对更正后的时间。' : '同一事项有两处不同时间，请核对原文后选择。',
      options: [], evidenceIds: citations.map(item => item.id) })
  }
}

// Both deliverables must already exist and have their own literal names.
// An explicit instruction to create one and attach the other is distinct
// from a single submission, even when both share one delivery window.
function creationWithAttachment(task, attached, point, source, cited) {
  if (!point || point.type !== 'submission_deadline' || point.relatedTaskTempIds.length !== 1
      || !point.rawText || task.completionCriteria.length || attached.length !== 2
      || attached.some(m => !m.required || !m.relatedTaskTempIds.includes(task.tempId))
      || !cited.some(e => e.quote.includes(point.rawText) && point.evidenceIds.includes(e.id))
      || source.length > 200 || /未|不|无|别|禁止|请勿|暂缓|取消|更正|如果|如需|可选|自愿|选择|或|仅限|另行|分别|[？?]/u.test(source)) return
  // Accept a leading time only if the entire source starts with this exact
  // quoted deadline and both actions are under that one deadline.
  const trimmed = source.trim()
  const raw = point.rawText.replace(/前$/u, '')
  const prefix = trimmed.replace(/^(?:请|须|需|务必)?[于在]?/u, '')
  const timed = raw && prefix.startsWith(raw + '前') && source.split(raw).length === 2
    && /^(?:\d{4}年)?\d{1,2}月\d{1,2}[日号](?:上午|下午|中午|晚上)?(?:\d{1,2}[:：]\d{2}|\d{1,2}点(?:半)?)?$/u.test(raw)
  const body = timed ? prefix.slice(raw.length + 1) : trimmed
  const match = /^(?:请|须|需|务必)?(制作|撰写|绘制|编写)((?:一[张份幅篇])?)([\p{Script=Han}A-Za-z0-9]{2,28})并(附上|附)([\p{Script=Han}A-Za-z0-9]{2,28})(?:[（(](?:提交窗口|提交时间|提交截止|截止时间)[：:]([^（）()]{2,30})[）)])?。?$/u.exec(body)
  if (!match) return
  const [, first, quantity, left, second, right, due] = match
  const phrase = first + quantity + left + '并' + second + right
  if (task.title !== phrase || first !== task.actionVerb || (timed ? Boolean(due) : !due?.includes(point.rawText))
      || !cited.some(e => e.quote.includes(phrase)) || left.includes(right) || right.includes(left)
      || ![left, right].every(name => attached.some(m => m.name === name))
      || /并|和|与|以及|提交|上传|补交|填写|打印|不得|老师|代为/u.test(left + right)) return
  return { first, left, second, right, quantity }
}

// One umbrella task may carry two materials with different mandatory verbs.
// Require the two verb-object pairs in source order, their individual material
// citations and the containing task's evidence. Neither item is auto-selected.
function pairedMaterialActions(task, attached, point, source, cited, evidence) {
  if (source.length > 450 || task.completionCriteria.length || attached.length !== 2 || task.materialTempIds.length !== 2
      || attached.some(m => !m.required || !task.materialTempIds.includes(m.tempId)
        || m.relatedTaskTempIds.length !== 1 || m.relatedTaskTempIds[0] !== task.tempId)
      || /示例|举例|代办|代为|自愿|可选|无须办理|无需申请|暂缓|取消|另行|更正|[？?]/u.test(source)) return
  const trimmed = source.trim()
  const handling = /^(申请|办理|登记|申领)([\p{Script=Han}A-Za-z0-9]{2,24})时[，,](?:应|须|需|必须|务必)(出示|展示|携带)([\p{Script=Han}A-Za-z0-9]{2,24})[，,]?并(?:同时)?(提交|上交|递交)([\p{Script=Han}A-Za-z0-9]{2,24})(?=[。；;]|$)/u.exec(trimmed)
  const production = /^(?:学生|同学们?)?(?:请|应|须|需|必须|务必)?(制作|绘制|撰写|编写)([\p{Script=Han}A-Za-z0-9]{2,24})[，,]?并(?:同时)?(提交|递交|上交|附上)([\p{Script=Han}A-Za-z0-9]{2,24})(?=[。；;]|$)/u.exec(trimmed)
  if (!handling && !production) return
  const [first, left, second, right] = handling ? handling.slice(3) : production.slice(1)
  if (left.includes(right) || right.includes(left) || /及|以及|与|或|和|并|另|无须|不|无需|若|免|改为|由|老师|代替|示范|提前|以后|之后/u.test(left + right)) return
  const rest = trimmed.slice((handling || production)[0].length)
  if (handling) {
    if (point || task.inferenceLevel !== 'strong_inference' || task.selected || !task.description?.includes(handling[1] + handling[2] + '时')
        || task.actionVerb !== handling[1] || task.actionObject !== handling[2]
        || !cited.some(e => e.quote.includes(handling[0]))
        || (rest && !/^[。；;](?:(?:随附|所附|附件)[^。！？；;]{1,40}(?:仅供参考|系参考资料|为参考资料)(?:[，,](?:无需|无须)提交)?。?)?$/u.test(rest))) return
  } else {
    if (task.actionVerb !== first + '并' + second || !task.actionObject.includes(left) || !task.actionObject.includes(right)
        || task.title !== first + left + '并' + second + right) return
    if (point) {
      if (point.type !== 'submission_deadline' || point.relatedTaskTempIds.length !== 1 || !point.rawText
          || !/^[。；;](?:提交)?截止(?:时刻|日期|时间)?(?:见备注)?[：:]/u.test(rest)
          || rest.replace(/^[。；;][^：:]+[：:]/u, '').replace(/。$/u, '') !== point.rawText
          || !point.evidenceIds.some(id => evidence.get(id)?.quote.includes(point.rawText))
          || /如果|若|或|未|待|暂|之前另|更改/u.test(rest)) return
    } else if (rest && rest !== '。') return
  }
  for (const [verb, name] of [[first, left], [second, right]]) {
    const phrase = verb + name
    if (source.split(phrase).length !== 2 || !cited.some(e => e.quote.includes(phrase))
        || !attached.some(m => m.name === name && m.evidenceIds.some(id => {
          const quote = evidence.get(id)?.quote
          return quote && source.includes(quote) && quote.includes(phrase)
        }))) return
  }
  return { first, left, second, right }
}

// Split only explicit, independent verb-object pairs in a single quoted
// requirement. Two documents submitted together remain one action.
function splitObligations(list, materials, tasks, evidence, source, points, events) {
  for (const task of [...list]) {
    if (task.hierarchyType !== 'task' || task.parentTempId || task.dependencyTempIds.length
        || task.timePointTempIds.length > 1 || tasks.length >= 20 || list.length >= 20
        || tasks.some(t => t.parentTempId === task.tempId || t.dependencyTempIds.includes(task.tempId))
        || PROMPT_INJECTION_SIGNAL.test(source)) continue
    const linked = points.filter(p => p.relatedTaskTempIds.includes(task.tempId))
    const shared = linked[0]
    if (linked.length !== task.timePointTempIds.length || (shared && shared.tempId !== task.timePointTempIds[0])) continue
    const cited = task.evidenceIds.map(id => evidence.get(id)).filter(e => e && source.includes(e.quote))
    const attached = materials.filter(m => task.materialTempIds.includes(m.tempId) || m.relatedTaskTempIds.includes(task.tempId))
    const paired = !events.length && tasks.length === 1 && points.length === linked.length
      && pairedMaterialActions(task, attached, shared, source, cited, evidence)
    if (!paired && (task.inferenceLevel !== 'explicit' || task.selected === false)) continue
    const creation = paired || creationWithAttachment(task, attached, shared, source, cited)
    if (shared && !creation && (shared.type !== 'event_start' || shared.relatedTaskTempIds.length >= 20
        || !shared.rawText || source.split(shared.rawText).length !== 2
        || !shared.evidenceIds.some(id => evidence.get(id)?.quote.includes(shared.rawText))
        || events.length !== 1 || events[0].startTimePointTempId !== shared.tempId
        || /事先|提前|会前|会后|分别|改为|取消|延期|另行|自愿|截止|无需|不得|免于|不必/u.test(source))) continue
    const hits = creation ? [creation] : cited.flatMap(ref => {
      if (/无需|无须|不必|不要|不需|不用|未要求|不可|禁止|请勿|已经|取消|另行|自愿|选择|是否|或者|可选|如果|仅限|视情况|如需|暂缓|[？?]/u.test(ref.quote)) return []
      const parts = ref.quote.match(/(出示|携带|带|携|展示|领取|打印)([^，,。；;、\n]{2,36}?)(?:并且|并|，再|、|同时)(提交|上交|递交|交|上传|报告|说明|汇报)([^，,。；;、\n]{2,36})/u)
      if (!parts || source.split(parts[0]).length !== 2) return []
      const [, first, left, second, tail] = parts
      if (first === '带' && /携带|自带|附带|连带|带领/u.test(parts.input.slice(Math.max(0, parts.index - 1), parts.index + 2))) return []
      const right = tail.replace(/(?:即可|就行|就可以)$/u, '')
      if (/不|无须|勿|非|无需|改为|再由|后由|或|并|另|[一二三四五六七八九十\d]+[月日点时]/u.test(left + right)
          || !right || right === left || /和|与|另|同时|及/u.test(right) || left.includes(right) || right.includes(left)) return []
      const local = source.slice(0, source.indexOf(parts[0])).split(/[。；;！？\n]/u).at(-1)
      if (/禁止|请勿|不必|不用|无需|无须|不再|取消|可选|是否|已经|如果|若|如需|自愿|暂缓|免于|不要|拒绝/u.test(local)) return []
      return [{ first, left, second, right }]
    })
    if (hits.length !== 1) continue
    const { first, left, second, right } = hits[0]
    const combined = task.title + task.actionObject
    const has = (object) => combined.includes(object) || attached.some(m => m.name === object)
    if (!has(left) || !has(right) || attached.some(m => m.name !== left && m.name !== right)
        || tasks.some(t => t !== task && [left, right].some(s => (t.title + t.actionObject).includes(s)))) continue
    const id = 'separate-' + task.tempId.slice(0, 86)
    if ([...tasks, ...events, ...materials, ...points].some(t => t.tempId === id) || evidence.has(id)) continue
    const item = (verb, object, tempId) => ({
      ...task, tempId, title: verb + object, actionVerb: verb, actionObject: object, description: task.description,
      completionCriteria: [], estimatedMinutes: null, materialTempIds: attached.filter(m => m.name === object).map(m => m.tempId),
      evidenceIds: [...task.evidenceIds], selected: false, inferenceLevel: 'strong_inference', userConfirmationRequired: true,
    })
    if (task.materialTempIds.some(id => !attached.some(m => m.tempId === id))) continue
    const a = item(first, left, task.tempId)
    if (creation?.quantity) {
      a.actionObject = creation.quantity + left
      a.title = first + a.actionObject
    }
    const b = item(second, right, id)
    for (const m of attached) {
      const owner = m.name === left ? a : b
      m.relatedTaskTempIds = [...new Set(m.relatedTaskTempIds.map(t => t === task.tempId ? owner.tempId : t))]
    }
    if (shared) shared.relatedTaskTempIds = [...shared.relatedTaskTempIds, b.tempId]
    Object.assign(task, a)
    list.splice(list.indexOf(task) + 1, 0, b)
    tasks.push(b)
  }
}

// An event described in a cited clause can be lost when an action is nested
// inside its title. Recover only a unique explicit occurrence, never an RSVP,
// a cancellation, a deadline, an optional invitation or an unsupported date.
function alignActivities({ tasks, standalone, events, points, evidence, source }) {
  const claimed = new Set([...tasks, ...events, ...points].map(item => item.tempId))
  const fresh = prefix => {
    let n = 1
    while (claimed.has(prefix + n)) n++
    claimed.add(prefix + n)
    return prefix + n
  }
  const occurrences = /集合|复核|评审|答辩|面试|培训|讲座|宣讲|说明会|见面会|开幕式|闭幕式/gu
  for (const point of points) {
    if (!['event_start', 'task_deadline'].includes(point.type) || !point.rawText || !source.includes(point.rawText)
        || source.split(point.rawText).length !== 2) continue
    const relevant = point.evidenceIds.map(id => evidence.get(id)).filter(item =>
      item?.quote.includes(point.rawText) && source.includes(item.quote))
    if (relevant.length !== 1) continue
    const ref = relevant[0]
    const sentence = source.split(/[；;。！!？?\n]/u).find(s => s.includes(point.rawText))
    if (!sentence || /暂不|已不|不再|取消|推迟|延期|暂停|仅供|自愿|可选|假如|是否|如果|改为|不用|无须|禁止|请勿|无需/u.test(sentence)) continue
    const clauses = ref.quote.split(/[；;。！!？?\n]/u).filter(s => s.includes(point.rawText))
    if (clauses.length !== 1 || /无需|不必|不要|没有|已不|未定是否|是否|可能|或许|如果|取消|推迟|延期|暂停|仅供|自愿|可选|截止|之前|提前|以后|后再|申请|报名|提交|上传|通知书|结果|意见|名单|材料|(?:日|号|\d|点|分)前/u.test(ref.quote)
        || PROMPT_INJECTION_SIGNAL.test(source)) continue
    const clause = clauses[0]
    const terms = clause.match(occurrences) || []
    if (terms.length !== 1) continue
    const term = terms[0]
    const gathering = term === '集合' && /集合(?:并|需|要|后|时|现场|，|、|请|务必|完成){0,4}签到/u.test(clause)
    const review = /^(?:复核|评审)$/u.test(term)
      && /(?:导师|老师|评委|专家组|学院|委员会)(?:说|将|近期|届时|拟|会|于|安排|统一|组织|集中){0,5}(?:复核|评审)/u.test(clause)
      && /近期|即将|拟于|安排在|届时|开展|举行/u.test(clause)
    if (!gathering && !review) continue
    const linked = events.filter(e => e.startTimePointTempId === point.tempId || e.endTimePointTempId === point.tempId)
    if (linked.length > 1 || linked.some(e => !e.title.includes(term) || e.endTimePointTempId === point.tempId)) continue
    if (!linked.length && events.some(e => e.title.includes(term))) continue
    if (review && point.normalizedValue !== null && point.type !== 'event_start') continue
    if (!linked.length) {
      if (events.length >= 30) continue
      const title = review ? clause.match(/(?:导师|老师|评委|专家组|学院|委员会)/u)[0] + term : term
      events.push({
        tempId: fresh('event-scope-'), title, description: clause.slice(0, 500), startTimePointTempId: point.tempId,
        endTimePointTempId: null, location: null, evidenceIds: [ref.id], confidence: Math.min(0.7, ref.confidence),
        inferenceLevel: 'strong_inference', selected: false,
      })
    }
    point.type = 'event_start'
    // The host's review time is not a student's submission deadline.
    if (review) {
      for (const task of tasks) task.timePointTempIds = task.timePointTempIds.filter(id => id !== point.tempId)
      point.relatedTaskTempIds = []
      continue
    }
    const sign = tasks.filter(task => (task.title + task.actionObject).includes('签到'))
    if (sign.length || tasks.length >= 20 || standalone.length >= 20 || source.split('签到').length !== 2) continue
    const task = {
      tempId: fresh('task-scope-'), hierarchyType: 'task', title: '完成集合签到', actionVerb: '完成',
      actionObject: '集合签到', description: clause, evidenceIds: [ref.id], timePointTempIds: [point.tempId],
      confidence: Math.min(0.7, ref.confidence), inferenceLevel: 'strong_inference', estimatedMinutes: null,
    }
    const suggestion = normalizeTask(task, standalone.length, new Set(evidence.keys()))
    if (suggestion && point.relatedTaskTempIds.length < 20) {
      standalone.push(suggestion)
      tasks.push(suggestion)
      point.relatedTaskTempIds.push(task.tempId)
    }
  }
}

// Match the local parser's noon convention, but leave the inferred minute
// unchecked. A truncated quote must not hide a clock, qualifier or correction.
function suggestNoon(point, source, evidence, referenceTime, timezone) {
  if (point.normalizedValue !== null || point.precision !== 'vague' || timezone !== 'Asia/Shanghai' || point.timezone !== timezone) return
  const date = /^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]中午(?:前)?$/u.exec(point.rawText)
  if (!date || source.split(point.rawText).length !== 2
      || !point.evidenceIds.some(id => evidence.get(id)?.quote.includes(point.rawText))
      || /改为|调整|更正|延期|推迟|延至|取消|另行|改至|改到|提前|暂定|原定|时区|当地时间|夏令时|UTC|GMT|美东|东京时间|纽约时间/iu.test(source)
      || PROMPT_INJECTION_SIGNAL.test(source)) return
  const line = source.split(/[。；;！!\n]/u).find(s => s.includes(point.rawText))
  if (!line || /约|前后|左右|大概|大致|可能|或|待定|预计|不是|并非|不在|[?？]|[至到~～—-]\s*\d/u.test(line)) return
  // A preceding comma can terminate a different assignment, never a choice of two dates.
  const [prefix, after] = line.split(point.rawText)
  const before = prefix.split(/[，,]/u).at(-1)
  if (prefix !== before && !/(?:交|上传|填写|完成|截止)/u.test(prefix.slice(0, prefix.length - before.length))) return
  if (/[\d年月]\s*$/u.test(before)
      || !/^前?(?:$|[，,：:、｜|]|交|提交|上传|填写|上交|完成|截止)/u.test(after.trimStart())
      || /(?:\d+月|[\d一二三四五六七八九十]+[日号点时]|\d+[:：]\d+|[早中下上]午|晚上|凌晨)/u.test(before + after)) return
  let year = date[1]
  if (!year) {
    if (/年/u.test(source) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/u.test(referenceTime)) return
    const instant = Date.parse(referenceTime)
    const referenceDay = referenceTime.slice(0, 10)
    if (!Number.isFinite(instant) || new Date(referenceDay).toISOString().slice(0, 10) !== referenceDay) return
    const local = new Date(instant + 8 * 3_600_000)
    if (Math.abs(local.getUTCMonth() + 1 - Number(date[2])) > 6) return
    year = String(local.getUTCFullYear())
  }
  const day = year + '-' + date[2].padStart(2, '0') + '-' + date[3].padStart(2, '0')
  if (Number(year) < 1992 || Number(year) > 2099 || !Number.isFinite(Date.parse(day))
      || new Date(day).toISOString().slice(0, 10) !== day) return
  Object.assign(point, { normalizedValue: day + 'T12:00:00+08:00', precision: 'exact',
    isAllDay: false, needsConfirmation: true, selected: false })
}

// A public display window is not a student's appointment. Only suppress
// detached event bounds, never a deadline or a conditional appeal window.
function publicDisplayOnly(points, source, evidence) {
  const declinedResponse = /(?:^|[，,。；;：:\n])\s*(?:未要求|不要求|无需)(?:个人|学生|同学)(?:提交|确认|回复)(?:或(?:确认|回复|提交))?(?=\s*(?:$|[，,。；;！!\n]))/u
  const denial = declinedResponse.test(source) ? declinedResponse : /(?:^|[，,。；;：:\n])\s*(?:本(?:通知|消息|公示))?(?:(?:无需|无须|不必|不用)(?:全体)?(?:学生|同学)|(?:全体)?(?:学生|同学)(?:无需|无须|不必|不用))办理(?:任何|相关)?(?:事项|手续)(?=\s*(?:$|[，,。；;！!\n]))/u
  if (!denial.test(source) || /异议|如有|若|申诉|质疑|反映|反馈|补充|请|但|除外|仍须|还需|另需|办理截止|讲座|会议|培训|说明会|答辩/u.test(source)
      || PROMPT_INJECTION_SIGNAL.test(source)) return false
  const remainder = source.replace(denial, '')
  if (ACTION_VERBS.some(verb => remainder.includes(verb))) return false
  const periods = source.split(/[。；;！!\n]/u).filter(s => /公示(?:期|时间|自|从|日期|起止)/u.test(s))
  return periods.length === 1 && points.every(p => ['event_start', 'event_end'].includes(p.type)
    && !p.relatedTaskTempIds.length && !p.relatedMaterialTempIds.length && p.rawText && periods[0].includes(p.rawText)
    && source.split(p.rawText).length === 2
    && p.evidenceIds.some(id => evidence.get(id)?.quote.includes(p.rawText)))
}

// Voluntary participation is a choice. Preserve concrete registration steps
// for review, but a bare participation policy cannot create an extra duty.
function voluntaryRegistration(tasks, events, points, materials, evidence, source) {
  const cue = /自愿(?:报名|参加|参与)|(?:参加|参与|报名)(?:完全)?自愿|自愿选择是否(?:报名|参加)/u
  const redundant = new Set()
  if (!cue.test(source) || PROMPT_INJECTION_SIGNAL.test(source)) return redundant
  const hasCue = item => item.evidenceIds.some(id => {
    const quote = evidence.get(id)?.quote
    if (!quote || !source.includes(quote)) return false
    const subject = item.actionObject || item.title
    return quote.split(/[。；;！？\n]/u).some(sentence =>
      cue.test(sentence) && !/并非自愿|不是自愿|取消自愿|改为必修|必须参加|务必参加/u.test(sentence)
      && (sentence.includes(subject) || (events.length <= 1 && !quote.includes(subject))))
  })
  const optionalEvents = events.filter(event => hasCue(event)
    || (events.length === 1 && tasks.some(t => t.actionVerb === '报名' && t.actionObject === event.title && hasCue(t))))
  for (const event of optionalEvents) event.selected = false
  // Separate citations can be consecutive clauses of the same statement.
  // Require the title and the unique scheduled start in the first, and a
  // literal reference back to this activity in the second.
  const adjacentChoice = (event, task) => {
    const start = points.find(p => p.tempId === event.startTimePointTempId && p.type === 'event_start')
    if (!start?.rawText || source.split(start.rawText).length !== 2 || source.split(event.title).length !== 2
        || points.some(p => p.type === 'registration_deadline') || /取消|更正|改为|必须|务必|强制|另有/u.test(source)) return false
    return event.evidenceIds.some(id => {
      const first = evidence.get(id)?.quote
      if (!first?.includes(event.title) || !first.includes(start.rawText) || /[；;，,。！？\n]/u.test(first)) return false
      return task.evidenceIds.some(key => {
        const second = evidence.get(key)?.quote
        return /^本(?:次)?(?:活动|讲座|培训|课程)自愿报名$/u.test(second)
          && (source.includes(first + '，' + second) || source.includes(first + ',' + second))
      })
    })
  }
  for (const task of tasks) {
    if (task.actionVerb !== '报名' || (!hasCue(task) && !optionalEvents.some(e => e.title === task.actionObject))) continue
    task.selected = false
    const event = optionalEvents.find(e => e.title === task.actionObject
      && (e.evidenceIds.some(id => task.evidenceIds.includes(id)) || adjacentChoice(e, task)))
    if (!event || events.length !== 1 || task.parentTempId || task.dependencyTempIds.length || task.timePointTempIds.length
        || task.materialTempIds.length || task.completionCriteria.length || task.hierarchyType !== 'task'
        || tasks.some(t => t.parentTempId === task.tempId || t.dependencyTempIds.includes(task.tempId))
        || [...points, ...materials].some(item => item.relatedTaskTempIds.includes(task.tempId))) continue
    const bare = /(?:^|[，,。；;：:\n])\s*(?:本(?:次)?(?:活动|讲座|培训|课程))?\s*自愿报名(?=[。；;，,！!\n]|$)/u
    if (bare.test(source) && !/报名|申请|链接|登记|填表|填写|扫码|名额|截止|预约|网址|二维码|私信|联系|回复|提交|交给|发给|报给|平台|https?:/u.test(source.replace(bare, ''))) {
      redundant.add(task)
    }
  }
  return redundant
}

function countedDiscussionPrompt(task, materials, evidence, source) {
  if (task.actionVerb !== '准备' || task.inferenceLevel !== 'explicit'
      || !/^(?:[1-9]\d?|[一二三四五六七八九十两]{1,3})[条个道](?:讨论|交流|访谈|采访)问题$/u.test(task.actionObject)
      || materials.some(m => m.name === task.actionObject || m.relatedTaskTempIds.includes(task.tempId))) return false
  const action = task.actionVerb + task.actionObject
  if (source.split(action).length !== 2 || !task.evidenceIds.some(id => evidence.get(id)?.quote.includes(action))) return false
  const sentence = source.split(/[。；;！?？\n]/u).find(line => line.includes(action))
  const lead = sentence?.split(action)[0]
  return Boolean(lead && /请|须|需|务必|应|要求/u.test(lead)
    && !/不|未|无|勿|没有|取消|自愿|并非|选择|可选|如果|有兴趣|如有|暂缓|禁止|是否|可以|已(?:经)?准备/u.test(sentence))
}

function channelOrNull(value) {
  const name = text(value, 100)
  return /^(?:上传|上交|提交|交付|发送|报送|递交|交|提供|填写|未说明|未指定|未提及|不详|未知|待定)$/u.test(name) ? null : name || null
}

// If the source itself names a reviewer and an explicit document preparation
// instruction, keep their dates separate even when the model omitted evidence.
// Only a closed two-sentence notice is eligible. Do not accept generated text
// as a quote, a deadline, or a commitment to attend.
function pendingDocumentReview(raw, source, evidence, last, object) {
  const parts = source.trim().replace(/[。！!]$/u, '').split(/[。；;！!\n]/u)
  if (parts.length !== 2 || parts[1].trim() !== last || raw.timePoints?.length || raw.events?.length
      || raw.materials?.length || raw.standaloneTasks?.length || raw.tasks?.length
      || raw.ambiguities?.length || raw.ignoredContent?.length || evidence.length > 118) return
  const statement = parts[0].trim()
  const review = /^(导师|老师|学院|专家组|评委会)(?:说|将|拟)?(近期|近日|这几天)(?:会|将|统一|集中)?(复核|审核|评审|核查)([\p{Script=Han}A-Za-z0-9]{2,30})[，,](?:具体)?(?:哪天|日期|时间)(?:待通知|另行通知|等群里通知|尚未确定)$/u.exec(statement)
  if (!review || review[4] !== object || /不|未|无|检查后|作废|代替|否决|忽略|保密/u.test(object)) return
  const ids = ['prep-action', 'prep-document', 'review-start', 'host-review', 'review-date', 'prep-wording', 'review-wording']
  if (evidence.some(e => ids.includes(e.id)) || new Set(evidence.map(e => e.id)).size !== evidence.length) return
  const quote = (id, phrase, field) => {
    const prior = evidence.find(e => e.quote === phrase)
    if (prior) return prior.id
    evidence.push({ id, quote: phrase, quotedText: phrase, field, sourceId: 'pending-source', extractionMethod: 'ai', confidence: 0.8 })
    return id
  }
  const action = quote('prep-wording', last, 'requirement')
  const reviewId = quote('review-wording', statement, 'event')
  const event = { evidenceIds: [reviewId], selected: false, confidence: 0.7 }
  return { action, schedule: {
    timePoints: [{ ...event, tempId: 'review-start', type: 'event_start', rawText: review[2], normalizedValue: null,
      needsConfirmation: true, precision: 'vague', relatedTaskTempIds: [], relatedMaterialTempIds: [] }],
    events: [{ ...event, tempId: 'host-review', title: review[1] + review[3] + object,
      inferenceLevel: 'strong_inference', description: statement, startTimePointTempId: 'review-start' }],
    ambiguities: [{ id: 'review-date', field: review[3] + '时间',
      message: review[1] + '将在“' + review[2] + '”' + review[3] + object + '，具体日期待通知。原文没有给出个人准备截止时间。',
      evidenceIds: [reviewId], options: [] }],
  } }
}

// A contradictory "information only" flag can erase an explicit preparation
// instruction. Require an independently quoted final sentence, the same words
// in the action reason and a concrete document. Do not infer a deadline from
// a reviewer's schedule or convert preparation into submission.
function citedPreparation(raw, source, evidence, summary) {
  if (summary.notificationType !== 'information_only' || summary.requiresAction !== true
      || typeof summary.actionReason !== 'string' || raw.projectMatch?.decision !== 'standalone_task'
      || source.length > 380 || raw.conflicts?.length || raw.milestones?.length || raw.projectSuggestion
      || raw.projectMatch?.matchedProjectId || PROMPT_INJECTION_SIGNAL.test(source)
      || /不用|不要|不必|无须|无需|不得|取消|并非|可以|如果|如需|条件|示例|样例|举例|例如|暂缓|可选|自愿|已经|仅限|[“”‘’「」?？]/u.test(source)
      || /不需|无需|不必|没有要求|并非|不是|无须|不用/u.test(summary.actionReason)) return
  const last = source.trim().replace(/[。！!]$/u, '').split(/[。；;！!\n]/u).at(-1).trim()
  const match = /^(?:请(?:同学们|大家)?|现在|目前|务必)(?:先)?(?:把([\p{Script=Han}A-Za-z0-9]{2,30})准备好|准备好?([\p{Script=Han}A-Za-z0-9]{2,30}))$/u.exec(last)
  const object = match?.[1] || match?.[2]
  if (!object || !/(?:说明|报告|表格|计划书|申请表|证明|清单|提纲|初稿|记录|材料|文件)$/u.test(object)
      || /或者|以及|同时|并|再|与|和|提交|上交|交给|上传|领取|转告|老师|导师|由|代为|[年月日号点时]前/u.test(object)
      || !summary.actionReason.includes(last) || source.split(last).length !== 2) return
  const review = pendingDocumentReview(raw, source, evidence, last, object)
  const refs = evidence.filter(e => e.quote.replace(/[。！!]$/u, '') === last)
  if (!review && (refs.length !== 1 || (new Set(evidence.map(e => e.id))).size !== evidence.length)) return
  const action = review?.action ?? refs[0].id
  const tasks = raw.standaloneTasks || raw.tasks || []
  const materials = raw.materials || []
  if (!Array.isArray(tasks) || !Array.isArray(materials) || tasks.length > 1 || materials.length > 1) return
  const [task] = tasks
  const [material] = materials
  if (task && (task.actionVerb !== '准备' || task.actionObject !== object || !strings(task.evidenceIds).includes(action))) return
  if (material && (material.name !== object || !strings(material.evidenceIds).includes(action))) return
  if (task) {
    if (task.title !== '准备' + object || task.parentTempId || task.timePointTempIds?.length
        || raw.events?.length || raw.timePoints?.length || (raw.tasks && raw.standaloneTasks)) return
    return { sourceSummary: { ...summary, notificationType: 'uncertain' },
      standaloneTasks: [{ ...task, selected: false }], materials: materials.map(m => ({ ...m, selected: false })) }
  }
  if (material || raw.events?.length || raw.timePoints?.length || evidence.some(e => ['prep-action', 'prep-document'].includes(e.id))) return
  const link = { evidenceIds: [action], selected: false, confidence: 0.7 }
  return {
    sourceSummary: { ...summary, notificationType: 'uncertain' },
    ...review?.schedule,
    standaloneTasks: [{ ...link, tempId: 'prep-action', title: '准备' + object, actionVerb: '准备', actionObject: object,
      description: last, inferenceLevel: 'strong_inference', materialTempIds: ['prep-document'] }],
    materials: [{ ...link, tempId: 'prep-document', name: object, required: true, relatedTaskTempIds: ['prep-action'] }],
  }
}

export function normalizeRecognitionResult(raw, sourceContent, nowIso, timezone = 'Asia/Shanghai') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.schemaVersion !== '2.0') return null
  const rawEvidence = Array.isArray(raw.evidence) ? raw.evidence : []
  const evidence = rawEvidence.slice(0, 120).flatMap((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const quote = text(item.quotedText || item.quote, 500)
    if (!quote || !sourceContent.includes(quote)) return []
    return [{ id: text(item.id, 100, `evidence-${index + 1}`), sourceId: 'pending-source', quote, quotedText: quote, field: ['title', 'deadline', 'materials', 'description', 'project', 'milestone', 'event', 'requirement'].includes(item.field) ? item.field : 'description', extractionMethod: 'ai', confidence: number01(item.confidence, 0.8) }]
  })
  const prep = raw.sourceSummary && citedPreparation(raw, sourceContent, evidence, raw.sourceSummary)
  if (prep) raw = { ...raw, ...prep, quality: { ...raw.quality, needsHumanReview: true } }
  const evidenceIds = new Set(evidence.map((item) => item.id))
  const normalizeTasks = (items, limit = 20) => Array.isArray(items) ? items.slice(0, limit).map((item, index) => normalizeTask(item, index, evidenceIds)).filter(Boolean) : []
  const milestones = (Array.isArray(raw.milestones) ? raw.milestones : []).slice(0, 10).flatMap((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const workPackages = (Array.isArray(item.workPackages) ? item.workPackages : []).slice(0, 8).flatMap((workPackage, packageIndex) => {
      if (!workPackage || typeof workPackage !== 'object' || Array.isArray(workPackage)) return []
      return [{ tempId: text(workPackage.tempId, 100, `work-package-${index + 1}-${packageIndex + 1}`), title: text(workPackage.title || workPackage.name, 100, `工作包 ${packageIndex + 1}`), objective: text(workPackage.objective || workPackage.description, 300), order: Number.isFinite(workPackage.order) ? workPackage.order : packageIndex + 1, evidenceIds: strings(workPackage.evidenceIds).filter((id) => evidenceIds.has(id)), tasks: normalizeTasks(workPackage.tasks || workPackage.actions, 20) }]
    })
    return [{ tempId: text(item.tempId, 100, `milestone-${index + 1}`), title: text(item.title || item.name, 100, `阶段 ${index + 1}`), objective: text(item.objective || item.description, 300), order: Number.isFinite(item.order) ? item.order : index + 1, evidenceIds: strings(item.evidenceIds).filter((id) => evidenceIds.has(id)), workPackages, tasks: normalizeTasks(item.tasks || item.actions, 20) }]
  })
  let standaloneTasks = normalizeTasks(raw.standaloneTasks || raw.tasks, 20)
  const allTasks = () => [...standaloneTasks, ...milestones.flatMap((milestone) => [...milestone.tasks, ...milestone.workPackages.flatMap((workPackage) => workPackage.tasks)])]
  const seen = new Set()
  const duplicates = new Set()
  for (const task of allTasks()) {
    const key = `${task.actionVerb}|${task.actionObject}|${task.timePointTempIds.join(',')}`.toLowerCase()
    if (seen.has(key)) duplicates.add(task.tempId)
    else seen.add(key)
  }
  standaloneTasks = standaloneTasks.filter((task) => !duplicates.has(task.tempId))
  milestones.forEach((milestone) => {
    milestone.tasks = milestone.tasks.filter((task) => !duplicates.has(task.tempId))
    milestone.workPackages.forEach((workPackage) => { workPackage.tasks = workPackage.tasks.filter((task) => !duplicates.has(task.tempId)) })
  })
  let materials = (Array.isArray(raw.materials) ? raw.materials : []).slice(0, 60).flatMap((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !text(item.name, 100)) return []
    return [{ tempId: text(item.tempId, 100, `material-${index + 1}`), name: text(item.name, 100), required: item.required !== false, formatRequirements: strings(item.formatRequirements, 10), namingRequirements: strings(item.namingRequirements, 10), quantity: Number.isFinite(item.quantity) ? Math.max(1, Math.min(100, Math.round(item.quantity))) : null, submissionChannel: channelOrNull(item.submissionChannel), relatedTaskTempIds: strings(item.relatedTaskTempIds), evidenceIds: strings(item.evidenceIds).filter((id) => evidenceIds.has(id)), confidence: number01(item.confidence), selected: item.required !== false && item.selected !== false && strings(item.evidenceIds).some((id) => evidenceIds.has(id)) }]
  })
  let timePoints = (Array.isArray(raw.timePoints) ? raw.timePoints : []).slice(0, 60).flatMap((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !TIME_POINT_TYPES.has(item.type)) return []
    const normalizedValue = item.normalizedValue === null || !Number.isNaN(new Date(item.normalizedValue).getTime()) ? item.normalizedValue : null
    const linkedEvidence = strings(item.evidenceIds).filter((id) => evidenceIds.has(id))
    const needsConfirmation = Boolean(item.needsConfirmation) || normalizedValue === null
    return [{ tempId: text(item.tempId, 100, `time-${index + 1}`), type: item.type, rawText: text(item.rawText, 160), normalizedValue, timezone: text(item.timezone, 80, 'Asia/Shanghai'), isAllDay: Boolean(item.isAllDay), precision: ['exact', 'date_only', 'relative', 'vague'].includes(item.precision) ? item.precision : 'vague', needsConfirmation, relatedTaskTempIds: strings(item.relatedTaskTempIds), relatedMaterialTempIds: strings(item.relatedMaterialTempIds), evidenceIds: linkedEvidence, confidence: number01(item.confidence), selected: item.selected !== false && linkedEvidence.length > 0 && normalizedValue !== null && !needsConfirmation }]
  })
  let events = (Array.isArray(raw.events) ? raw.events : []).slice(0, 30).flatMap((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !text(item.title, 100)) return []
    const linkedEvidence = strings(item.evidenceIds).filter((id) => evidenceIds.has(id))
    const inferenceLevel = INFERENCE_LEVELS.has(item.inferenceLevel) ? item.inferenceLevel : linkedEvidence.length ? 'explicit' : 'optional_suggestion'
    return [{ tempId: text(item.tempId, 100, `event-${index + 1}`), title: text(item.title, 100), description: text(item.description, 500), startTimePointTempId: text(item.startTimePointTempId, 100) || null, endTimePointTempId: text(item.endTimePointTempId, 100) || null, location: text(item.location, 160) || null, evidenceIds: linkedEvidence, confidence: number01(item.confidence), inferenceLevel, selected: item.selected !== false && inferenceLevel === 'explicit' && linkedEvidence.length > 0 }]
  })
  const rawMatch = raw.projectMatch && typeof raw.projectMatch === 'object' ? raw.projectMatch : {}
  const decision = ['new_project', 'existing_project', 'standalone_task', 'uncertain'].includes(rawMatch.decision) ? rawMatch.decision : 'uncertain'
  const sourceSummaryRaw = raw.sourceSummary && typeof raw.sourceSummary === 'object' ? raw.sourceSummary : {}
  const normalizeConflicts = (items) => Array.isArray(items) ? items.slice(0, 30).flatMap((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const type = ['deadline', 'project_match', 'duplicate', 'hierarchy', 'other'].includes(item.type) ? item.type : 'other'
    const message = text(item.message || item.description, 500)
    if (!message) return []
    return [{
      id: text(item.id || item.tempId, 100, `conflict-${index + 1}`),
      type,
      message,
      entityTempIds: strings(item.entityTempIds || item.relatedTempIds),
      evidenceIds: strings(item.evidenceIds).filter((id) => evidenceIds.has(id)),
      requiresDecision: item.requiresDecision !== false,
    }]
  }) : []
  const normalizeAmbiguities = (items) => Array.isArray(items) ? items.slice(0, 30).flatMap((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const fieldName = text(item.field || item.subject || item.type, 100)
    const message = text(item.message || item.description, 500)
    if (!fieldName || !message) return []
    return [{
      id: text(item.id || item.tempId, 100, `ambiguity-${index + 1}`),
      field: fieldName,
      message,
      options: strings(item.options, 12),
      evidenceIds: strings(item.evidenceIds).filter((id) => evidenceIds.has(id)),
    }]
  }) : []
  const normalizeIgnoredContent = (items) => Array.isArray(items) ? items.slice(0, 30).flatMap((item) => {
    if (typeof item === 'string') return text(item, 500) ? [{ text: text(item, 500), reason: 'other' }] : []
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const ignoredText = text(item.text || item.content, 500)
    if (!ignoredText) return []
    const reason = ['background', 'contact', 'address', 'policy', 'format_requirement', 'other'].includes(item.reason) ? item.reason : 'other'
    return [{ text: ignoredText, reason }]
  }) : []
  const markerMatches = [...sourceContent.matchAll(REAL_NOTICE_MARKER)]
  const lastMarker = markerMatches.at(-1)
  const markerEnd = lastMarker ? (lastMarker.index ?? 0) + lastMarker[0].length : -1
  const trustedActionContent = markerEnd >= 0 && PROMPT_INJECTION_SIGNAL.test(sourceContent.slice(0, markerEnd))
    ? sourceContent.slice(markerEnd)
    : sourceContent
  const explicitActionInSource = ACTION_VERBS.some((verb) => trustedActionContent.includes(verb))
  const informationOnly = sourceSummaryRaw.notificationType === 'information_only' || (sourceSummaryRaw.requiresAction === false && !explicitActionInSource)
  const evidenceById = new Map(evidence.map((item) => [item.id, item]))
  if (sourceSummaryRaw.requiresAction === false && !allTasks().length && !events.length && !materials.length
      && timePoints.length && publicDisplayOnly(timePoints, trustedActionContent, evidenceById)) timePoints = []
  if (!raw.conflicts?.length && !PROMPT_INJECTION_SIGNAL.test(sourceContent)) {
    for (const point of timePoints) suggestNoon(point, trustedActionContent, evidenceById, nowIso, timezone)
  }
  for (const task of allTasks()) {
    // Refine a generic predicate only when the cited clause carries the full action.
    const reading = task.actionVerb === '完成' && /^(.{2,70}?)(?:的)?阅读$/u.exec(task.actionObject)
    if (reading && !/[、，,；;或与及和并]/u.test(reading[1]) && task.evidenceIds.some((id) =>
      evidenceById.get(id)?.quote.includes('完成' + task.actionObject))) {
      task.actionVerb = '阅读'
      task.actionObject = reading[1]
    }
    if (task.materialTempIds.length > 0 || !DELIVERABLE_CREATION_VERBS.has(task.actionVerb)) continue
    const questions = !raw.conflicts?.length && !PROMPT_INJECTION_SIGNAL.test(sourceContent)
      && countedDiscussionPrompt(task, materials, evidenceById, trustedActionContent)
    if (!questions && !DELIVERABLE_NOUN.test(task.actionObject)) continue
    const tempId = `material-from-${task.tempId}`
    if (materials.length >= 60 || materials.some(m => m.tempId === tempId)) continue
    materials.push({
      tempId,
      name: task.actionObject,
      required: true,
      formatRequirements: [],
      namingRequirements: [],
      quantity: null,
      submissionChannel: null,
      relatedTaskTempIds: [task.tempId],
      evidenceIds: [...task.evidenceIds],
      confidence: task.confidence,
      selected: !questions && task.evidenceIds.length > 0,
    })
    task.materialTempIds = [tempId]
  }
  const currentTasks = allTasks()
  const hasSupportedAction = (task) => task.evidenceIds.some((id) => {
    const quote = evidenceById.get(id)?.quotedText || ''
    return quote.includes(task.actionVerb)
  })
  const hasTrustedEvidence = (task) => task.evidenceIds.some((id) => trustedActionContent.includes(evidenceById.get(id)?.quotedText || ''))
  const sharesContext = (left, right) => left.evidenceIds.some((id) => right.evidenceIds.includes(id))
    || left.materialTempIds.some((id) => right.materialTempIds.includes(id))
    || left.timePointTempIds.some((id) => right.timePointTempIds.includes(id))
  const eventSupportsTask = (task) => EVENT_ONLY_VERBS.has(task.actionVerb) && events.some((event) =>
    event.evidenceIds.some((id) => task.evidenceIds.includes(id))
      || event.title.includes(task.actionObject)
      || task.actionObject.includes(event.title))
  if (!informationOnly && !raw.conflicts?.length && !PROMPT_INJECTION_SIGNAL.test(sourceContent)) {
    alignAttendance({ tasks: currentTasks, events, points: timePoints, materials, evidence: evidenceById, source: trustedActionContent, timezone })
  }
  const voluntary = voluntaryRegistration(currentTasks, events, timePoints, materials, evidenceById, trustedActionContent)
  const keepTask = (task) => {
    if (voluntary.has(task)) return false
    if (informationOnly || !hasTrustedEvidence(task) || FORMAT_ONLY_VERBS.has(task.actionVerb) || eventSupportsTask(task)) return false
    if (PASSIVE_RESULT_VERBS.has(task.actionVerb) && PASSIVE_RESULT_OBJECT.test(task.actionObject) && !hasSupportedAction(task)) return false
    if (hasSupportedAction(task)) return true
    return !currentTasks.some((candidate) => candidate.tempId !== task.tempId
      && SUBMISSION_VERBS.has(candidate.actionVerb)
      && hasSupportedAction(candidate)
      && sharesContext(task, candidate))
  }
  standaloneTasks = standaloneTasks.filter(keepTask)
  milestones.forEach((milestone) => {
    milestone.tasks = milestone.tasks.filter(keepTask)
    milestone.workPackages.forEach((workPackage) => { workPackage.tasks = workPackage.tasks.filter(keepTask) })
  })
  const survivingTasks = allTasks()
  const survivingTaskIds = new Set(survivingTasks.map((task) => task.tempId))
  if (informationOnly) {
    materials = []
    timePoints = []
    events = []
  } else {
    const canLink = !PROMPT_INJECTION_SIGNAL.test(sourceContent) && sourceSummaryRaw.requiresAction === true
    const claimed = new Set([...evidenceIds, ...[...survivingTasks, ...timePoints, ...materials, ...events, ...milestones,
      ...milestones.flatMap(m => m.workPackages)].map(item => item.tempId)])
    const context = { tasks: survivingTasks, materials, evidence: evidenceById, source: trustedActionContent, claimed }
    const workingForm = canLink && !raw.conflicts?.length ? retainWorkingForm(context) : null
    materials = materials.filter((material) => {
      const relatedTasks = survivingTasks.filter((task) => material.relatedTaskTempIds.includes(task.tempId))
      return material === workingForm || relatedTasks.length === 0 || relatedTasks.some((task) => !RECEIVE_ONLY_VERBS.has(task.actionVerb))
    }).map((material) => ({ ...material, relatedTaskTempIds: material.relatedTaskTempIds.filter((id) => survivingTaskIds.has(id)) }))
    if (canLink && !milestones.length && !events.length && decision !== 'existing_project') {
      const extra = suggestUnlinkedDelivery({ ...context, materials, points: timePoints })
      const item = extra && normalizeTask(extra.task, standaloneTasks.length, evidenceIds)
      if (item) {
        standaloneTasks.push(item)
        survivingTasks.push(item)
        materials.push(extra.material)
        extra.point.relatedTaskTempIds = [item.tempId]
        extra.point.relatedMaterialTempIds = [extra.material.tempId]
        extra.point.selected = false
      }
    }
    for (const task of survivingTasks) {
      const predicate = refinePredicate(task, task.evidenceIds.map(id => evidenceById.get(id)?.quote),
        { source: trustedActionContent, tasks: survivingTasks, materials, reviewable: canLink && !raw.conflicts?.length })
      if (predicate) Object.assign(task, predicate)
    }
    const lists = [standaloneTasks, ...milestones.flatMap(m => [m.tasks, ...m.workPackages.map(w => w.tasks)])]
    if (!raw.conflicts?.length) {
      if (canLink && !milestones.length) alignCompoundDuties({ tasks: survivingTasks, standalone: standaloneTasks,
        events, points: timePoints, materials, evidence: evidenceById, source: trustedActionContent })
      for (const list of lists) splitObligations(list, materials, survivingTasks, evidenceById, trustedActionContent, timePoints, events)
    }
    alignActivities({ tasks: survivingTasks, standalone: standaloneTasks, events, points: timePoints,
      evidence: evidenceById, source: trustedActionContent })
    for (const task of survivingTasks) survivingTaskIds.add(task.tempId)
    const materialIds = new Set(materials.map((material) => material.tempId))
    const eventTimeIds = new Set(events.flatMap((event) => [event.startTimePointTempId, event.endTimePointTempId]).filter(Boolean))
    timePoints = timePoints.map((timePoint) => {
      const relatedTasks = survivingTasks.filter((task) => timePoint.relatedTaskTempIds.includes(task.tempId))
      const relatedEvidenceText = timePoint.evidenceIds.map((id) => evidenceById.get(id)?.quotedText || '').join('\n')
      let type = eventTimeIds.has(timePoint.tempId) ? timePoint.type : deadlineRole(timePoint, relatedTasks, relatedEvidenceText)
      if (!raw.conflicts?.length && !eventTimeIds.has(timePoint.tempId) && type === 'task_deadline'
          && isFormFiling(timePoint, relatedTasks, trustedActionContent, evidenceById)) type = 'submission_deadline'
      if (canLink && !raw.conflicts?.length && !eventTimeIds.has(timePoint.tempId) && type === 'registration_deadline'
          && isApplicationFiling(timePoint, { tasks: survivingTasks, materials, points: timePoints,
            source: trustedActionContent, evidence: evidenceById })) {
        type = 'submission_deadline'
        timePoint.selected = false
      }
      let rawText = timePoint.rawText
      if (rawText && sourceContent.includes(`${rawText}前`) && !rawText.endsWith('前')) rawText = `${rawText}前`
      const normalizedValue = timePoint.precision === 'date_only' && typeof timePoint.normalizedValue === 'string'
        ? timePoint.normalizedValue.match(/^\d{4}-\d{2}-\d{2}/u)?.[0] || timePoint.normalizedValue
        : timePoint.normalizedValue
      return {
        ...timePoint,
        type,
        rawText,
        normalizedValue,
        isAllDay: timePoint.precision === 'date_only' ? true : timePoint.isAllDay,
        relatedTaskTempIds: timePoint.relatedTaskTempIds.filter((id) => survivingTaskIds.has(id)),
        relatedMaterialTempIds: timePoint.relatedMaterialTempIds.filter((id) => materialIds.has(id)),
      }
    })
    const timePointIds = new Set(timePoints.map((timePoint) => timePoint.tempId))
    events = events.map((event) => ({
      ...event,
      startTimePointTempId: event.startTimePointTempId && timePointIds.has(event.startTimePointTempId) ? event.startTimePointTempId : null,
      endTimePointTempId: event.endTimePointTempId && timePointIds.has(event.endTimePointTempId) ? event.endTimePointTempId : null,
    }))
    const taskMaterialIds = new Set(materials.map((material) => material.tempId))
    const taskTimeIds = new Set(timePoints.map((timePoint) => timePoint.tempId))
    const normalizeTaskReferences = (task) => ({ ...task, materialTempIds: task.materialTempIds.filter((id) => taskMaterialIds.has(id)), timePointTempIds: task.timePointTempIds.filter((id) => taskTimeIds.has(id)) })
    standaloneTasks = standaloneTasks.map(normalizeTaskReferences)
    milestones.forEach((milestone) => {
      milestone.tasks = milestone.tasks.map(normalizeTaskReferences)
      milestone.workPackages.forEach((workPackage) => { workPackage.tasks = workPackage.tasks.map(normalizeTaskReferences) })
    })
    // A missing attachment ID may have prevented the earlier ownership check.
    // Retry only the local link check after the invalid references are removed.
    if (canLink && !workingForm && !raw.conflicts?.length && materials.length < 40) {
      retainWorkingForm({ ...context, tasks: allTasks(), materials })
    }
  }
  // A short heading can carry the only mention of the object in a notice.
  // Keep the original excerpt too. Require a unique heading, a cited action in
  // that same sentence, and an exact object match. Never promote selection.
  const heading = /^([^。！？；：:\n]{2,36})[：:]([^。！？；\n]{1,260})/u.exec(trustedActionContent)
  if (heading && !PROMPT_INJECTION_SIGNAL.test(heading[0]) && evidence.length < 120) {
    const subject = heading[1].trim().replace(/(?:别错过|提醒|通知|要求|安排)$/u, '').trim()
    const anchor = 'source-subject'
    if (subject.length >= 3 && !evidenceIds.has(anchor) && trustedActionContent.split(subject).length === 2) {
      const tasks = allTasks().filter((task) => task.evidenceIds.length < 20 && task.actionObject.includes(subject)
        && !task.evidenceIds.some(id => evidenceById.get(id)?.quote.includes(subject))
        && task.evidenceIds.some(id => {
          const quote = evidenceById.get(id)?.quote
          return quote && heading[2].includes(quote) && trustedActionContent.split(quote).length === 2
        }))
      if (tasks.length) {
        evidence.push({ id: anchor, sourceId: 'pending-source', quote: subject, quotedText: subject,
          field: 'title', extractionMethod: 'ai', confidence: 0.8 })
        for (const task of tasks) task.evidenceIds = [...task.evidenceIds, anchor]
      }
    }
  }
  const conflicts = informationOnly ? [] : normalizeConflicts(raw.conflicts)
  const ambiguities = informationOnly ? [] : normalizeAmbiguities(raw.ambiguities)
  if (!informationOnly && !raw.conflicts?.length && !PROMPT_INJECTION_SIGNAL.test(sourceContent)) {
    guardMeetingDetails({ tasks: allTasks(), events, points: timePoints, ambiguities,
      evidence: new Map(evidence.map(e => [e.id, e])), source: trustedActionContent })
  }
  guardAudience(allTasks(), events, ambiguities, evidence, trustedActionContent, materials, timePoints)
  if (!informationOnly && !PROMPT_INJECTION_SIGNAL.test(sourceContent)) {
    guardQuotedTime({ points: timePoints, conflicts, ambiguities, evidence: evidenceById, source: trustedActionContent, timezone, tasks: allTasks(), events })
  }
  guardChangedDates(conflicts, timePoints, evidence, ambiguities, trustedActionContent, allTasks(), materials)
  const missingDependency = reviewDependencies(allTasks(), ambiguities)
  const taskCount = allTasks().filter((task) => task.hierarchyType === 'task').length
  const subtaskCount = allTasks().filter((task) => task.hierarchyType === 'subtask').length
  const overFragmented = taskCount > 20 || subtaskCount > 40
  const qualityRaw = raw.quality && typeof raw.quality === 'object' ? raw.quality : {}
  if (overFragmented) allTasks().forEach((task) => { task.selected = false })
  const result = {
    schemaVersion: '2.0', promptVersion: RECOGNITION_PROMPT_VERSION, modelName: RECOGNITION_MODEL_NAME, createdAt: text(raw.createdAt, 80, nowIso),
    sourceSummary: { title: text(sourceSummaryRaw.title, 160, '未命名来源'), sourceType: text(sourceSummaryRaw.sourceType, 30, 'text'), notificationType: NOTIFICATION_TYPES.has(sourceSummaryRaw.notificationType) ? sourceSummaryRaw.notificationType : 'uncertain', summary: text(sourceSummaryRaw.summary, 800), requiresAction: Boolean(sourceSummaryRaw.requiresAction), actionReason: text(sourceSummaryRaw.actionReason, 300) },
    projectMatch: { decision, matchedProjectId: text(rawMatch.matchedProjectId, 100) || null, suggestedProjectTitle: text(rawMatch.suggestedProjectTitle, 160) || null, confidence: number01(rawMatch.confidence), reasons: strings(rawMatch.reasons, 12) },
    projectSuggestion: raw.projectSuggestion && typeof raw.projectSuggestion === 'object' ? { title: field(raw.projectSuggestion.title, text(rawMatch.suggestedProjectTitle || sourceSummaryRaw.title, 160, '未命名项目')), category: field(raw.projectSuggestion.category, '其他', true), objective: field(raw.projectSuggestion.objective, ''), description: field(raw.projectSuggestion.description, '') } : null,
    milestones, standaloneTasks, materials, timePoints, events, evidence,
    conflicts, ambiguities, ignoredContent: normalizeIgnoredContent(raw.ignoredContent),
    quality: { overallConfidence: number01(qualityRaw.overallConfidence), hierarchyConfidence: number01(qualityRaw.hierarchyConfidence), dateConfidence: number01(qualityRaw.dateConfidence), evidenceCoverage: number01(qualityRaw.evidenceCoverage), duplicateRisk: Math.max(number01(qualityRaw.duplicateRisk, 0), duplicates.size / Math.max(1, taskCount)), overFragmentationRisk: overFragmented ? 1 : number01(qualityRaw.overFragmentationRisk, 0), missingActionRisk: number01(qualityRaw.missingActionRisk, 0), needsHumanReview: Boolean(qualityRaw.needsHumanReview) || missingDependency || overFragmented || decision === 'uncertain', reviewReasons: [...new Set([...(missingDependency ? ['前置事项未能对应，请人工核对'] : []), ...strings(qualityRaw.reviewReasons, 20), ...(duplicates.size ? ['存在重复任务，已从默认结果中合并'] : []), ...(overFragmented ? ['任务数量超过安全阈值，可能拆分过细'] : []), ...(decision === 'uncertain' ? ['项目归属不确定'] : [])])] },
  }
  return !informationOnly && !raw.conflicts?.length && !PROMPT_INJECTION_SIGNAL.test(sourceContent)
    ? reviewProjectScope(result, trustedActionContent) : result
}
