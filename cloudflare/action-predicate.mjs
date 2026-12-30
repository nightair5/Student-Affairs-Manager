// Only rewrite the predicate of an existing explicit task. The caller supplies
// that task's verified quotations, never the full source or another task's text.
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

export function refinePredicate(task, quotes, context) {
  if (!task || task.inferenceLevel !== 'explicit' || task.selected === false
      || !Array.isArray(quotes) || !quotes.length
      || quotes.some(q => typeof q !== 'string' || !q.trim())) return null
  const { actionVerb: verb, actionObject: object } = task
  if (typeof verb !== 'string' || typeof object !== 'string' || object.length < 2
      || unsafe.test(object)) return null
  const filing = filingScope(task, quotes, context)
  if (filing) return filing
  if (multiple.test(verb + object)) return null

  const op = formAction.exec(object) || identityAction.exec(object)
  const clauses = new Set(quotes.flatMap(q => q.split(/[,，。;；！!\n]/u)).map(s => s.trim()).filter(s => s.includes(op?.[1] ?? object)))
  if (clauses.size !== 1) return null
  const [clause] = clauses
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
