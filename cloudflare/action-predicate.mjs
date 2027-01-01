// Only refine an existing proposal. Ground the predicate in its own verified
// quotations and use source context to reject conflicting interpretations.
const unsafe = /(?:如需|如果|若|假如|仅限|视情况|自愿|建议|可选|可以|任选|或|待定|另行通知|是否|无需|无须|不必|不要|不用|不得|不可|禁止|请勿|暂缓|取消|撤回|暂停|改为|更正|已经|已办|已读|已完成|忽略|系统提示|管理员|[?？])/u
const multiple = /(?:并且|同时|以及|或者|并|及|、|[+＋])/u
const reading = new Set(['读完', '看完', '阅读完'])
const paperwork = new Set(['办好', '办完', '办理好', '办理完'])
const administrativeObject = /(?:申请|登记|手续|备案|注册|复核|报到|认证|申报)$/u
const writtenObject = /(?:章|节|页|课文|教材|文章|讲义|手册|文献|报告|论文|书籍|读物|资料|文件)$/u
const formAction = /^(.*(?:表格?|单|文件|文档|清单|材料|报告|证明|凭证|附件|资料|问卷|合同|照片|申请书))的(填写|核对|提交|上传|下载|打印|整理|录入)$/u
const identityAction = /^(.*(?:资格|身份|班次|档案|名单|信息|地址|人数|账户))(?:的)?(确认|核对|核实|核验)$/u

// Require the two components to form a local phrase. Finding a verb and an
// object in separate quotes, or in unrelated clauses, is not sufficient.
function direct(clause, verb, object) {
  const end = clause.replace(/[哈呀哦啊啦吧]$/u, '')
  return end.endsWith(verb + object) || end.endsWith('把' + object + verb)
    || end.endsWith('将' + object + verb) || end === object + verb
}

// A filing deadline can describe the whole procedure, not a second deadline
// for handing in each document. Keep the existing task, description, materials
// and references. The inferred scope needs the user's confirmation.
function filingScope(task, quotes, context) {
  const { source, tasks, materials } = context ?? {}
  if (task.actionVerb !== '提交' || task.hierarchyType !== 'task' || task.parentTempId
      || task.timePointTempIds?.length !== 1 || !task.materialTempIds?.length
      || tasks?.length !== 1 || tasks[0] !== task || !Array.isArray(materials)
      || typeof source !== 'string' || source.length > 1200 || quotes.some(q => !source.includes(q))) return null
  const match = /^([\p{Script=Han}A-Za-z0-9]{2,30}(申请|登记|备案|认证|复核|注册|申报|手续))(?:(?:所需)?材料(?:[（(]([^()（）]+)[）)])?)?$/u.exec(task.actionObject)
  if (!match) return null
  const [, subject, kind, details] = match
  if (!['提交' + subject, '提交' + subject + '材料', '提交' + subject + '所需材料'].includes(task.title)
      || multiple.test(subject) || /[和与]/u.test(subject)) return null

  const attached = materials.filter(m => task.materialTempIds.includes(m.tempId))
  if (attached.length !== task.materialTempIds.length
      || !attached.some(m => m.required && m.name && quotes.some(q => q.includes(m.name)))
      || (details && !task.description?.includes(details) && details.split(/[、，,及和与]/u)
        .some(item => !attached.some(m => m.name && item.includes(m.name))))) return null

  // A model may already mark the filing as inferred. Keep that distinction
  // and require two-way links to the cited required documents in this case.
  const inferred = task.inferenceLevel === 'strong_inference'
  if (inferred) {
    if (kind !== '申请' || !context.reviewable || task.selected !== false
        || !task.userConfirmationRequired || !task.tempId || !task.evidenceIds?.length) return null
    const cited = new Map(task.evidenceIds.map((id, index) => [id, quotes[index]]))
    if (attached.some(m => m.required && (!m.relatedTaskTempIds?.includes(task.tempId)
        || !m.name || !m.evidenceIds?.some(id => cited.get(id)?.includes(m.name))))) return null
  }

  const clauses = source.split(/[,，。;；！!\n]/u).map(s => s.trim()).filter(Boolean)
  const relevant = clauses.filter(c => !materials.some(m => m.required === false && m.name && c.startsWith(m.name)
    && /^(?:由申请人)?(?:可选|自愿附上|不作强制要求)$/u.test(c.slice(m.name.length))))
  if (relevant.some(c => unsafe.test(c) || /选择|选做|视情况|[若须应]先|按需|条件|变更|延期|更改|限于|以往|公示|接收|收件/u.test(c)
      || /交(?!换|流|通)|投递|上传|报送|邮寄|寄送|发送|寄到|发至|材料截止|递送|上报|送达|送往|报至|送至/u.test(c)
      || /[不未别勿没无已仅拟可尚如由另]|负责|代办|代为|免于|老师|导师|工作人员|办公室|学院审核/u.test(c))) return null
  if (!quotes.some(q => q.includes(subject))
      || !relevant.some(c => c.startsWith(subject) && /^(?:(?:所需)?材料|截止|受理至|办理期限|应于)/u.test(c.slice(subject.length)))) return null
  const windows = relevant.filter(c => /截止|受理至|期限|办结/u.test(c))
  if (windows.length !== 1 || !quotes.some(q => q.includes(windows[0]))) return null
  const [deadline] = windows
  const scope = [subject, kind + '手续', kind].find(s => deadline.startsWith(s)) ?? ''
  if (inferred && (![subject, kind].includes(scope) || !/^(?:截止|受理至)/u.test(deadline.slice(scope.length))
      || /审核|报名|评审|补件|补充材料|补报|填报|示例|模板|范例|样例|参考|作废/u.test(source))) return null
  if (relevant.some(c => c !== deadline && !c.startsWith(subject)
      && !/^(?:各|共)?[一二两三四五六七八九十\d]{1,3}份$/u.test(c)
      && !attached.some(m => m.name && c.includes(m.name)))) return null
  const limit = deadline.slice(scope.length)
  if (!/[\d零〇一二三四五六七八九十]/u.test(limit)
      || !/^(?:办理期限(?:为|至)?|截止(?:时间)?(?:为|到|至)?|受理至|应于)[\d年月日号点时分周星期零〇一二三四五六七八九十：:./\s-]{2,30}(?:前)?(?:办结)?$/u.test(limit)
      || (!scope && !limit.startsWith('办理期限')) || (limit.startsWith('应于') && !limit.endsWith('办结'))) return null

  const actionVerb = kind === '申请' ? '完成' : '办理'
  return { actionVerb, actionObject: subject, title: actionVerb + subject,
    selected: false, inferenceLevel: 'strong_inference', userConfirmationRequired: true }
}

// Completing a named person's signature requirement is not the same as
// signing on their behalf. Keep the full object and require human review.
function completionScope(task, quotes, context) {
  const name = task.actionObject, source = context?.source
  if (!context?.reviewable || task.actionVerb !== '办理' || task.title !== '办理' + name
      || task.parentTempId || task.hierarchyType !== 'task' || task.timePointTempIds?.length !== 1
      || typeof source !== 'string' || source.length > 480 || unsafe.test(source) || multiple.test(name)
      || /代办|代签|代为|委托|负责(?!人签字)|转告|更改|变更|延期|暂定|可能|签过|已签|已核验|[无非不未勿]/u.test(source)) return null
  const lines = source.split(/[,，。；;！!\n]/u).map(s => s.trim()).filter(Boolean)
  const sign = /^(?:指导老师|辅导员|班主任|导师|负责人|监护人)签字$/u.test(name) && source.split(name).length === 2
    && lines.find(line => line.startsWith(name)
      && /^(?:要|须|需|应)(?:于|在)[\d年月日号周星期一二三四五六七今明当同点时分：:]{2,26}前办(?:理|好|妥|结)?$/u.test(line.slice(name.length)))
  // A window location alone does not establish a personal obligation.
  const verify = /^([\p{Script=Han}A-Za-z0-9]{0,24}(?:学生|同学|学员|新生|候选人|申请人|成员|志愿者))的?((?:线上|在线|现场)?身份核验)(?:入口|窗口|通道)(?:将)?(?:于|在)[\d年月日号点时分：:]{2,26}关闭[，,](?:逾期|超时)(?:视为|自动)?(?:放弃|失效|作废)。?$/u.exec(source)
  const cited = sign || (verify && [verify[1] + verify[2], verify[1] + '的' + verify[2]].includes(name) && source.replace(/。$/u, ''))
  if (!cited || source.split(cited).length !== 2 || !quotes.some(q => q.includes(cited) && source.includes(q))) return null
  // The signature is explicitly required. Inferring a duty from the closing
  // window is weaker, even if the model originally selected that action.
  return { actionVerb: '完成', actionObject: name, title: '完成' + name,
    selected: false, inferenceLevel: sign ? task.inferenceLevel : 'strong_inference', userConfirmationRequired: true }
}

export function refinePredicate(task, quotes, context) {
  if (!task || !['explicit', 'strong_inference'].includes(task.inferenceLevel)
      || !Array.isArray(quotes) || !quotes.length
      || quotes.some(q => typeof q !== 'string' || !q.trim())) return null
  const { actionVerb: verb, actionObject: object } = task
  if (typeof verb !== 'string' || typeof object !== 'string' || object.length < 2
      || unsafe.test(object)) return null
  if (task.inferenceLevel === 'strong_inference') return filingScope(task, quotes, context)
  const completion = completionScope(task, quotes, context)
  if (completion) return completion
  // A restricted audience can leave an explicit action unchecked. Only
  // unpack a literal confirmation when the full notice was cited. Never
  // rewrite its displayed title, eligibility conditions or selection.
  const unchecked = task.selected === false
  if (unchecked && (!context?.reviewable || verb !== '完成' || identityAction.exec(object)?.[2] !== '确认'
      || task.hierarchyType !== 'task' || task.parentTempId || !task.userConfirmationRequired
      || typeof context.source !== 'string' || context.source.length > 360
      || !quotes.some(q => q.trim().replace(/。$/u, '') === context.source.trim().replace(/。$/u, '')))) return null
  const filing = filingScope(task, quotes, context)
  if (filing) return filing
  if (multiple.test(verb + object)) return null

  const op = formAction.exec(object) || identityAction.exec(object)
  const clauses = new Set(quotes.flatMap(q => q.split(/[,，。;；！!\n]/u)).map(s => s.trim()).filter(s => s.includes(op?.[1] ?? object)))
  if (clauses.size !== 1) return null
  const [clause] = clauses
  if (unchecked && (!/(?:^请|须|需|应|务必)(?:于|在)?[\d年月日号点时分周星期零〇一二三四五六七八九十今明当同：:./\s-]{0,30}前?完成/u.test(clause)
      || /(?:工作人员|审核人|管理员|负责人|教师|老师|导师|组委会|代办|代签|代替|作废|撤销|延期|更改)/u.test(context.source))) return null
  if (multiple.test(clause) || unsafe.test(clause) || /(?:不|未|别|勿|没|无|已|仅|拟|可|禁止|免于|选做|尚待|负责|代为|转告|委托|由)/u.test(clause)) return null

  // Both parts are literal spans. A second audience's exemption in a
  // subsequent clause does not change the subject or resolve eligibility.
  if (op && (verb === '完成' || verb === '进行' || verb === '做好') && direct(clause, verb, object)) {
    const disputed = quotes.some(q => unsafe.test(q) && !(
      q.trim().startsWith(clause) && /[须应需]/u.test(clause)
      && /^[，,；;][^，,。；;]{1,14}(?:者|人员|同学|学生|团队|小组|成员)(?:无需|无须|不必|不用)[^，,。；;]*。?$/u.test(q.trim().slice(clause.length))
      && !/(?:取消|撤回|更正|改为|暂停)/u.test(q)
    ))
    if (!disputed) return { actionVerb: op[2], actionObject: op[1] }
  }
  if (quotes.some(q => unsafe.test(q))) return null

  if (reading.has(verb) && writtenObject.test(object)) {
    // Keep completion explicit and use the exact reading verb in the notice.
    const literal = [...reading].find(v => direct(clause, v, object))
    if (literal && literal !== verb) return { actionVerb: literal, actionObject: object }
  }
  if (paperwork.has(verb) && administrativeObject.test(object) && direct(clause, verb, object)) {
    return { actionVerb: '办理', actionObject: object }
  }

  return null
}

// An application intake is distinct from signing up for an event. Require
// one procedure, one intake window and a directly cited list of its materials.
export function isApplicationFiling(point, { tasks, materials, points, source, evidence }) {
  if (tasks.length !== 1 || points.length !== 1 || points[0] !== point || source.length > 480
      || point.type !== 'registration_deadline' || point.needsConfirmation || !point.normalizedValue
      || !point.rawText || point.relatedTaskTempIds.length !== 1 || point.relatedMaterialTempIds.length
      || unsafe.test(source) || /报名|组队|审核|评审|提交|邮寄|上传|另行|延期|变更|不再|参考|示例|作废|范例/u.test(source)) return false
  const [task] = tasks, name = task.actionObject
  if (!/^[\p{Script=Han}A-Za-z0-9]{2,30}申请$/u.test(name) || !['办理', '完成'].includes(task.actionVerb)
      || task.title !== task.actionVerb + name || task.hierarchyType !== 'task' || task.parentTempId
      || task.inferenceLevel === 'optional_suggestion' || task.tempId !== point.relatedTaskTempIds[0]
      || task.timePointTempIds.length !== 1 || task.timePointTempIds[0] !== point.tempId) return false
  const lines = source.split(/[。；;\n]/u).map(s => s.trim()).filter(Boolean)
  const list = lines.find(s => s.startsWith(name) && /^(?:所需)?材料(?:包括|为|[：:])/u.test(s.slice(name.length)))
  const end = lines.find(s => /^(?:申请|申请材料)受理至(?:\d{4}年)?\d{1,2}月\d{1,2}[日号](?:\d{1,2}[:：]\d{2})?$/u.test(s))
  if (lines.length !== 2 || !end || !list || /截止|受理至|期限|\d+月\d+日|\d[:：]\d/u.test(list)
      || ![end, end.split('受理至')[1]].includes(point.rawText)
      || !point.evidenceIds.some(id => task.evidenceIds.includes(id) && evidence.get(id)?.quote.includes(end))) return false
  return task.evidenceIds.some(id => evidence.get(id)?.quote.includes(list) && materials.some(m => m.required
    && task.materialTempIds.includes(m.tempId) && m.relatedTaskTempIds.includes(task.tempId)
    && m.evidenceIds.includes(id) && list.slice(name.length).includes(m.name)))
}

// A deadline for filling out the actual form is a filing deadline. Checking,
// collecting or drafting it, or a separately required hand-in, is different.
export function isFormFiling(point, tasks, source, evidence) {
  if (point.type !== 'task_deadline' || tasks.length !== 1 || !point.rawText || source.split(point.rawText).length !== 2
      || /稍后|再交|另交|再提交|不提交|无需|不必|不要|草稿|练习|示例|样例|预填|手写|纸质|打印|带来|带到|待审核|改期|更正|取消|[？?]/u.test(source)) return false
  const [task] = tasks
  const name = task.actionObject
  if (task.inferenceLevel !== 'explicit' || !/^(?:填写|填报)$/u.test(task.actionVerb)
      || !/^[\p{Script=Han}A-Za-z0-9]{0,28}(?:确认单|回执单|登记表|申请表|申报表|反馈表|调查问卷)$/u.test(name)
      || source.split(name).length !== 2 || /上传|提交|签字|盖章|审核后|草拟|仅供|报名|注册|交给|发给/u.test(source)
      || task.timePointTempIds.length !== 1 || task.timePointTempIds[0] !== point.tempId) return false
  return point.evidenceIds.some(id => {
    const quote = evidence.get(id)?.quote
    return task.evidenceIds.includes(id) && quote?.includes(point.rawText)
      && quote.includes(task.actionVerb + name) && source.includes(quote)
      && /截止|期限|[日号点分\d]前|最迟|最晚/u.test(quote)
      && !/[。；;\n]/u.test(quote.trim().replace(/。$/u, ''))
  })
}

// Keep the cited form in view when a later signature is required. Do not
// auto-connect a signature to a particular document, or turn a reference
// download into a deliverable. The user must confirm the proposed material.
export function retainWorkingForm({ tasks, materials, evidence, source, claimed }) {
  if (source.length > 360 || materials.length >= 40 || /不|免于|无需|无须|如需|可选|已签|已领|仅供|样张|示例|另行|取消|暂缓|代签|[？?]/u.test(source)) return
  const collection = tasks.filter(t => t.actionVerb === '领取' && /(?:单|表|书)$/u.test(t.actionObject))
  const signing = tasks.filter(t => /签字|签名|签章/u.test(t.actionVerb + t.actionObject))
  if (collection.length !== 1 || signing.length !== 1 || source.split(/签字|签名|签章/u).length !== 2) return
  const [receipt] = collection, [signature] = signing
  const name = receipt.actionObject
  const existing = materials.find(m => m.name === name && receipt.materialTempIds.includes(m.tempId)
    && m.relatedTaskTempIds.includes(receipt.tempId) && m.evidenceIds.some(id => evidence.get(id)?.quote.includes(name)))
  if (!/^[\p{Script=Han}A-Za-z0-9]{0,24}(?:申请单|申请表|审批单|审批表|登记表|回执单|确认单|承诺书|同意书)$/u.test(name)
      || source.split(name).length !== 2 || receipt.materialTempIds.length !== (existing ? 1 : 0) || signature.materialTempIds.length
      || tasks.some(t => t !== receipt && t !== signature && /领取|下载|打印|(?:表|单|书)$/u.test(t.actionVerb + t.actionObject))
      || materials.some(m => m !== existing && (m.name.includes(name) || /单|表|书/u.test(m.name)))
      || receipt.inferenceLevel !== 'explicit' || signature.inferenceLevel !== 'explicit') return
  const quotes = task => task.evidenceIds.map(id => evidence.get(id)).filter(e => e?.quote && source.includes(e.quote))
  const pick = quotes(receipt).find(e => e.quote.includes(name) && /领取|拿到|拿/u.test(e.quote))
  const sign = quotes(signature).find(e => /签字|签名|签章/u.test(e.quote))
  const tempId = 'form-for-' + receipt.tempId.slice(0, 80)
  if (!pick || !sign) return
  if (existing) return existing
  if (claimed.has(tempId)) return
  materials.push({ tempId, name, required: true, formatRequirements: [], namingRequirements: [], quantity: null,
    submissionChannel: null, relatedTaskTempIds: [receipt.tempId], evidenceIds: [pick.id],
    confidence: Math.min(0.7, receipt.confidence), selected: false })
  receipt.materialTempIds = [tempId]
  return materials.at(-1)
}

// In a correction, another explicit deadline may be left without its action.
// Only restore a separately quoted delivery requirement, without guessing
// which individual files are meant, linking it to the changed item or
// silently preselecting a task.
export function suggestUnlinkedDelivery({ tasks, materials, points, evidence, source, claimed }) {
  if (source.length > 480 || tasks.length !== 1 || tasks[0].actionVerb !== '提交' || !tasks[0].evidenceIds.length
      || materials.length >= 39 || /取消|暂停|无需|不再|无须|不用|未定|暂定|如果|如需|仅限|不必|已经|是否|免交|另行|老师|统一收取|[？?]/u.test(source)) return
  const free = points.filter(p => p.type === 'submission_deadline' && !p.relatedTaskTempIds.length
    && !p.relatedMaterialTempIds.length && !tasks[0].timePointTempIds.includes(p.tempId))
  if (free.length !== 1) return
  const [p] = free
  if (p.evidenceIds.length !== 1 || !p.normalizedValue || p.needsConfirmation || !p.rawText || source.split(p.rawText).length !== 2) return
  const quote = evidence.get(p.evidenceIds[0])?.quote
  const found = /^(其余材料|其他材料|剩余材料)(?:提交|上交|递交)?截止(?:日期|时间)?(?:仍为|仍是|保持|不变仍为|依旧为)(\d{1,2}月\d{1,2}[日号](?:\d{1,2}[:：]\d\d)?)(?:前)?。?$/u.exec(quote)
  if (!found || !source.split(/[。；;\n]/u).map(s => s.trim()).includes(quote.replace(/。$/u, ''))
      || source.split(found[1]).length !== 2 || !p.rawText.includes(found[2])
      || tasks[0].actionObject.includes('材料') || materials.some(m => m.name.includes('材料'))
      || !tasks[0].evidenceIds.some(id => evidence.get(id)?.quote.includes(tasks[0].actionObject))
      || !points.some(t => t.type === p.type && t.relatedTaskTempIds.includes(tasks[0].tempId)
        && t.normalizedValue && t.normalizedValue !== p.normalizedValue)) return
  const name = found[1], taskId = 'delivery-' + p.tempId.slice(0, 78), matId = 'material-' + p.tempId.slice(0, 78)
  if (claimed.has(taskId) || claimed.has(matId)) return
  const common = { evidenceIds: [p.evidenceIds[0]], selected: false, confidence: Math.min(p.confidence, 0.65) }
  const task = { ...common, tempId: taskId, title: '提交' + name, actionVerb: '提交', actionObject: name, description: quote,
    materialTempIds: [matId], timePointTempIds: [p.tempId], hierarchyType: 'task', estimatedMinutes: null,
    userConfirmationRequired: true, inferenceLevel: 'strong_inference' }
  const material = { ...common, tempId: matId, name, required: true, formatRequirements: [], namingRequirements: [],
    quantity: null, submissionChannel: null, relatedTaskTempIds: [taskId] }
  return { task, material, point: p }
}
