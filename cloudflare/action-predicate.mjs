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

export function refinePredicate(task, quotes) {
  if (!task || task.inferenceLevel !== 'explicit' || task.selected === false
      || !Array.isArray(quotes) || !quotes.length
      || quotes.some(q => typeof q !== 'string' || !q.trim())) return null
  const { actionVerb: verb, actionObject: object } = task
  if (typeof verb !== 'string' || typeof object !== 'string' || object.length < 2
      || multiple.test(verb + object) || unsafe.test(object)) return null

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
