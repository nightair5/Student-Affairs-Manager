// Project grouping is a review suggestion. Neither branch creates tasks, dates
// or evidence, and neither branch rewrites a reference to an existing project.
const compact = value => value.replace(/\s+/gu, '')

function registrationOnly(result, source, refs) {
  const { sourceSummary, projectSuggestion, milestones, timePoints, materials } = result
  if (!['file', 'image'].includes(sourceSummary.sourceType) || milestones.length !== 1
      || timePoints.length !== 1 || materials.length < 2 || source.length > 400
      || /项目|申报|申请|资助|补助|评选|比赛|竞赛|大赛|复核|审核|备案|立项|初赛|复赛|阶段|组队|后续|补充|更正|变更|取消|无需|不必|可选/u.test(compact(source))) return false
  const topic = projectSuggestion.title.value
  if (!/^[\p{Script=Han}A-Za-z0-9]{2,30}登记$/u.test(topic)) return false
  const [stage] = milestones
  const [task] = stage.tasks
  const [point] = timePoints
  if (stage.tasks.length !== 1 || stage.workPackages.length || !task.selected || task.hierarchyType !== 'task'
      || task.parentTempId || task.dependencyTempIds.length || task.inferenceLevel !== 'explicit'
      || !['上传', '提交', '上交', '递交'].includes(task.actionVerb) || !compact(task.actionObject).startsWith(topic + '材料')
      || point.type !== 'submission_deadline' || !point.rawText || !point.needsConfirmation || point.normalizedValue !== null
      || task.timePointTempIds.length !== 1 || task.timePointTempIds[0] !== point.tempId
      || point.relatedTaskTempIds.length !== 1 || point.relatedTaskTempIds[0] !== task.tempId) return false

  // Compare only with the literal noisy clock, never a guessed month or day.
  const clock = compact(point.rawText).replace(/前$/u, '')
  if (!/[IilOo]/u.test(clock) || !/^[\dIilOo]{1,2}月[\dIilOo]{1,2}[日号][\dIilOo]{1,2}[:：][\dIilOo]{2}$/u.test(clock)) return false
  const line = compact(source).replace(/^通知[：:]/u, '').replace(/。$/u, '')
  const [action, list, ...rest] = line.split(/[，,。；;]/u)
  if (!list || rest.length || !action.startsWith(topic + '材料') || !action.endsWith(clock + '前' + task.actionVerb)
      || !/^(?:请|应|需|须|务必)?[于在]?$/u.test(action.slice(topic.length + 2, -(clock.length + 1 + task.actionVerb.length)))
      || !/^(?:包含|含|包括)/u.test(list)) return false
  const quoted = (item, phrase) => item.evidenceIds.some(id => refs.get(id)?.includes(phrase))
  if (!quoted(task, action) || !quoted(point, clock) || !quoted(projectSuggestion.title, topic)) return false
  const names = list.replace(/^(?:包含|含|包括)[：:]?/u, '').split(/[、及和]/u)
  return names.length === materials.length && new Set(names).size === names.length
    && new Set(materials.map(m => compact(m.name))).size === names.length
    && task.materialTempIds.length === materials.length && materials.every(m => m.required && m.selected
      && task.materialTempIds.includes(m.tempId)
      && m.relatedTaskTempIds.length === 1 && m.relatedTaskTempIds[0] === task.tempId
      && names.includes(compact(m.name)) && quoted(m, compact(m.name)))
}

// A quoted schedule can support a topic even if its proposed tasks remain
// unselected. In that case every clause must independently state the action.
const shortVerbs = new Map([['确定', '定'], ['提交', '交'], ['上传', '传'], ['领取', '拿']])

function quotedStep(task, point, refs, clauses) {
  const when = compact(point.rawText)
  const object = compact(task.actionObject)
  if (!task.actionVerb || !object || task.parentTempId || task.hierarchyType !== 'task') return false
  const explicit = task.inferenceLevel === 'explicit' && task.selected
  const inferred = task.inferenceLevel === 'strong_inference' && !task.selected
  if (!explicit && !inferred) return false
  return task.evidenceIds.some(id => {
    const quote = refs.get(id)
    if (!point.evidenceIds.includes(id) || !quote?.includes(when) || !quote.includes(object)) return false
    if (!clauses) return true
    if (!clauses.includes(quote)) return false
    return [task.actionVerb, shortVerbs.get(task.actionVerb)].some(verb => verb && quote === when + verb + object)
  })
}

function scheduleTitle(result, source, refs) {
  const title = result.projectSuggestion.title
  const heading = /^([\p{Script=Han}A-Za-z0-9]{2,24}?)([二两三四五六七八九2-9])(?:件事|项安排|项任务)[：:]/u.exec(source)
  if (!heading || title.value !== heading[0].slice(0, -1)
      || !title.evidenceIds.some(id => refs.get(id) === title.value)
      || /通知|提醒|注意|以下|今天|明天|本周|本月|大家|各位|同学|取消|项目名|题为|[有做的这]$|计划$/u.test(heading[1])) return
  const count = Number(heading[2]) || '零一二三四五六七八九'.indexOf(heading[2].replace('两', '二'))
  if (count !== result.milestones.length || count !== result.timePoints.length) return
  if (/若|如需|如果|仅限|入选|入围|自愿|可选|取消|无需|不必|更正|修正|延期|改为|调整为|变更|原定|项目名称|命名为/u.test(compact(source))) return
  const inferred = result.milestones.some(stage => stage.tasks.some(t => t.inferenceLevel === 'strong_inference'))
  const clauses = inferred ? source.slice(heading[0].length).split(/[，,。；;\n]/u).map(compact).filter(Boolean) : null
  if (clauses && clauses.length !== count) return
  const days = new Set()
  for (const stage of result.milestones) {
    if (stage.tasks.length !== 1 || stage.workPackages.length) return
    const [task] = stage.tasks
    const point = result.timePoints.find(p => p.tempId === task.timePointTempIds[0])
    if (!point?.rawText || typeof point.normalizedValue !== 'string' || !point.type.endsWith('_deadline')
        || task.timePointTempIds.length !== 1 || point.relatedTaskTempIds.length !== 1
        || point.relatedTaskTempIds[0] !== task.tempId || !quotedStep(task, point, refs, clauses)) return
    const date = /^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]/u.exec(compact(point.rawText))
    if (!date || (date[1] && point.normalizedValue.slice(0, 4) !== date[1])) return
    const day = date[2].padStart(2, '0') + '-' + date[3].padStart(2, '0')
    if (point.normalizedValue.slice(5, 10) !== day) return
    days.add(day)
  }
  if (days.size === count) return heading[1] + (heading[1].endsWith('工作') ? '计划' : '工作计划')
}

export function reviewProjectScope(result, source) {
  const { projectMatch: match, projectSuggestion: suggestion } = result
  if (match.decision !== 'new_project' || match.matchedProjectId || !suggestion || !result.sourceSummary.requiresAction
      || !['uncertain', 'material_submission', 'course_assignment'].includes(result.sourceSummary.notificationType)
      || result.standaloneTasks.length || result.events.length || result.conflicts.length
      || suggestion.title.inferenceLevel !== 'strong_inference' || suggestion.title.value !== match.suggestedProjectTitle) return result
  const refs = new Map(result.evidence.filter(e => e.quote && source.includes(e.quote)).map(e => [e.id, compact(e.quote)]))
  if (refs.size !== result.evidence.length) return result
  if (registrationOnly(result, source, refs)) {
    return { ...result,
      projectMatch: { ...match, decision: 'standalone_task', confidence: Math.min(match.confidence, 0.7),
        reasons: ['多份登记材料共用一次提交，请核对是否需要单独建项目。'] },
      quality: { ...result.quality, needsHumanReview: true },
    }
  }
  const value = scheduleTitle(result, source, refs)
  if (!value) return result
  return { ...result, projectMatch: { ...match, suggestedProjectTitle: value },
    projectSuggestion: { ...suggestion, title: { ...suggestion.title, value } } }
}
