import type { MilestoneSuggestion, TaskSuggestionV2, TimePointSuggestionV2 } from './types'

function stageName(task: TaskSuggestionV2) {
  const { actionObject: object, actionVerb: verb } = task
  if (/报名|组队/u.test(task.title)) return '报名与组队'
  if (/(?:完成|提交|递交|报送|上传|办理|申请)/u.test(verb) && /申请/u.test(task.title)) return '申请提交'
  if (/^(?:修改|核对|复核)$/u.test(verb)) return '审核修改'
  const preparation = object.match(/^(.{2,8})(?:对象|提纲)$/u)
  if (preparation && !/和|及|、/u.test(object)) return preparation[1] + '准备'
  // Distinguish the drafts a student must hand in. Lists and logistics are
  // better described by their shared action than by the first attachment.
  const delivery = /^(?:交|提交|上传|交付|递交|上交|报送|发送)$/u.test(verb)
  if (object.length <= 24 && !/[、，,；;：:及和]|链接|附件|文件|材料|盖章|签字/u.test(object)
    && /(?:选题|研究问题|综述|稿|报告|设计表|计划书|问卷|方案)$/u.test(object)) return object
  if (delivery) return '正式提交'
  if (/制作|撰写|形成/u.test(verb)) return '内容制作'
  if (/准备|收集|盖章/u.test(verb)) return '资料准备'
  return task.title.slice(0, 100)
}

export function createLocalStages(
  tasks: TaskSuggestionV2[], times: TimePointSuggestionV2[], labels?: ReadonlyMap<string, string>,
): MilestoneSuggestion[] {
  const named = new Map<string, string>()
  for (const task of tasks) {
    const title = labels?.get(task.tempId)?.trim()
    if (title && title.length <= 100) named.set(task.tempId, title)
  }
  if (!tasks.length || (!named.size && tasks.length === 1 && tasks[0].materialTempIds.length < 2)) return []
  const byId = new Map(times.map(t => [t.tempId, t]))
  // Alongside explicit headings only group tasks actually covered by one.
  // The caller keeps all unassigned tasks available for individual review.
  const grouped = named.size ? tasks.filter(task => named.has(task.tempId)) : tasks
  const rows = grouped.map(task => {
    const point = task.timePointTempIds.map(id => byId.get(id)).find(t => t?.normalizedValue && !t.needsConfirmation)
    return { task, title: named.get(task.tempId) ?? stageName(task), when: point?.normalizedValue?.slice(0, 16) }
  })
  if (rows.every(row => row.when)) {
    const dateOnly = new Set(rows.filter(row => row.when?.length === 10).map(row => row.when))
    const key = (when = '') => dateOnly.has(when.slice(0, 10)) ? when.slice(0, 10) : when
    rows.sort((a, b) => key(a.when).localeCompare(key(b.when)))
  }
  const stages: MilestoneSuggestion[] = []
  for (const { task, title } of rows) {
    const last = named.size ? stages.find(stage => stage.title === title) : stages.at(-1)
    if (last && last.title === title) {
      last.tasks.push(task)
      last.evidenceIds = [...new Set([...last.evidenceIds, ...task.evidenceIds])].slice(0, 20)
      last.objective = last.tasks.map(item => item.title).join('、').slice(0, 300)
    } else {
      stages.push({
        tempId: 'milestone-' + (stages.length + 1), order: stages.length + 1, title,
        objective: task.title.slice(0, 300), evidenceIds: [...task.evidenceIds], tasks: [task], workPackages: [],
      })
    }
  }
  // Prefer a complete flat review to merging unrelated stages at the schema limit.
  return stages.length <= 10 ? stages : []
}
