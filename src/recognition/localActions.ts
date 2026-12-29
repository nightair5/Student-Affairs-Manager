import { meetingVerb, venueBeforeAction } from './eventVenue'

/** Decide who acts and what the governing action is before looking at nouns in its object. */
export interface LocalAction {
  kind: 'task' | 'event'
  verb: string
  combinedVerb?: string
  object: string
  title: string
  location?: string
  inferred?: boolean
}

export const conditionPattern = /^(?:(?:(?:申请人|参赛者|同学们?|学生|候选人|团队|队伍)?(?:如若|如果|若|如)|凡|仅限|仅已|只限|仅对)(?!下|期|何)|(?:已|未)?(?:进入|获|入选|入围|录用|通过|需要|使用|参加|申请|选用|涉及|符合|换过|更换|换班|有).{0,32}?(?:的同学|的学生|的团队|的队伍|的申请人|人员|者|后[需须请再]|的话)|(?:入围|入选|已录用|已报名|晋级)(?:团队|学生|同学|者|后|选手)|.{1,24}的(?:同学|学生|队伍|团队|申请人)(?:还|请|应|需|须|另|要|务必|记得))/u
// A named role can address the reader or be part of a document name.
// Only a subject introducing a request or a restricted window qualifies.
export function candidateAudience(text: string) {
  const match = /^(.{0,30}?)(?:候选人|入围选手|获奖者|入选者)(.*)$/u.exec(text)
  if (!match || /(?:提交|转交|上传|填写|打印|下载|核对|公布|联系|收集|汇总|推荐给)/u.test(match[1])) return false
  return /^(?:注意|请注意|看这里)?$/u.test(match[2])
    || /^(?:须|需|请|务必|应|于|在|记得|办理|完成)/u.test(match[2])
    || (/^的.{0,18}(?:核验|资格确认|认证|登记)/u.test(match[2])
      && /(?:窗口|截止|关闭|不再受理|不再接受|就关)/u.test(text))
}

function procedureName(value: string) {
  return value.replace(/^.{0,24}?(?:者|学生|团队|队伍|申请人|候选人|入围选手)的/u, '')
}

// Test the body after the actor. The 请 in 申请人 is not a request, and
// an eligibility phrase can itself contain an action ("若已提交申请表").
export function isPremise(text: string) {
  const body = text.replace(/^(?:申请人|参赛者|同学们?|学生|候选人|团队|队伍)(?=若|如)/u, '')
    .replace(/^(仅限|只限).{0,24}?(?:同学|学生|团队|队伍|申请人|者)/u, '$1')
  if (/(?:须|还要|需|请(?!人|表|书|材料)|务必|记得|可在|可于|随表附)/u.test(body)) return false
  if (/^(?:仅限|只限)/u.test(body)) return !/(?:办理|完成|确认|提交|上传|填写|回复|参加|出席).+/u.test(body)
  return /^(?:若|如)|(?:的|后|者|的话)$/u.test(body)
}

export const optionalPattern = /自愿|可选|选做|按需|任选|二选一|可自行|可自带|有意者|有需要|有就放|不作强制|非必需|非必须/u
export const revisionPattern = /改(?:期)?(?:至|为|到)|(?:推迟|延期|延长|顺延|延后|延迟|提前)(?:至|到)|调整(?:为|至|到)|更正(?:为|至)|变更(?:为|至)|现在是/u

// Prefer full delivery verbs, except where 回 or 付 starts the document
// (交回执、交回访记录、交付款凭证). Share the split across action,
// audience and joint-predicate parsing so all three keep the same object.
const sendWord = /提交|上传|上交|递交|报送|补交|交付(?!款)|交回(?!执(?!勤|照|行)|访(?:记录|报告|表|单|问卷)|函)|交(?!换|流|接(?!收)|通|互|易)/u.source
const action = new RegExp('交至|交到|' + sendWord + '|' + /发送|发到|发至|传到|传至|填写|填报|完成|准备|核对|确认|联系|回复|阅读|看完|下载|打印|盖章|签字|领取|整理|撰写|制作|报名(?!表|单|材料|信息|费|资格|者)|登记(?!表)|申请(?!表|人|书|材料)|确定|形成|弄好|复习|办理|办好|预约|修改|参加|出席|携带|携(?=[\u4e00-\u9fff])|带(?:来|上)?|出示|说明(?=.{1,16}进度)|报告(?=.{1,16}进度)|汇报|签到|缴纳|缴费|交接(?!收|单|表)|传(?=扫|文|材|照|报|原)|定(?=研究|调查)|拿(?=.{1,12}单)/u.source, 'u')
// The same deliverable may be both a material and the object of a date modifier.
const written = /(?:计划|心得(?:体会)?|总结|笔记)/u
export const courseDocumentSuffix = new RegExp('(?:作业|讲义|截图|纪要|课件|' + written.source + ')', 'u')
const writtenWork = new RegExp(written.source + '$', 'u')
const formats = /(?:PDF|DOCX?)(?:或者?(?:PDF|DOCX?))*(?:格式)?/u.source
const bracketed = '[（(]' + formats + '[）)]'
const leadingFormat = new RegExp('^(?:' + formats + '|' + bracketed + ')的?', 'iu')
const trailingFormat = new RegExp(bracketed + '$', 'iu')

// Use the same base name for a declared format and for its deadline.
export function writtenTitle(part: string) {
  const name = part.replace(leadingFormat, '').replace(trailingFormat, '').trim()
  return writtenWork.test(name) ? name : undefined
}
export const eventNoun = /答辩|讲座|宣讲(?:会)?|说明会|座谈会|交流会|成果交流|面试|例会|会议|大会|开会|班会|培训|考试|集合|陈述|研讨会|工作坊|加练|演出/u
const delivery = /^(?:提交|上传|递交|报送|交|交付|交回|发送|上交|补交|传到|传至|交至|交到|发到|发至|传|填写|填报|制作|撰写)$/u

const audience = new RegExp('^(?:已报名(?:但|且|而))?(?:截至|截止至|之前|前)?((?:还|尚)?(?:未|没(?:有)?)|已(?:经)?|不|免于?)'
  + '(?:选交|填写|完成|' + sendWord + ')(.{0,32}?)(的(?:同学|学生|团队|队伍|申请人|人员|人)|者)(.*)$', 'u')

/** The status of a hand-in describes the audience. A request can follow
 * immediately or after a comma, and may refer to a different document. */
export function submissionAudience(text: string) {
  const application = /^(?:尚未|未|已(?:经)?)报名(的?(?:同学|学生|团队|队伍|申请人)|者)(.*)$/u.exec(text)
  if (application && !/^(?:名单|信息|总数|数量|数|的)/u.test(application[2])) {
    return { object: '', boundary: application[1], request: application[2].replace(/^可以(?=参加|出席)/u, '') }
  }
  const match = audience.exec(text)
  if (!match || /^(?:名单|信息|总数|数量|数|的)/u.test(match[4])) return
  return { object: match[1].startsWith('已') ? '' : match[2], boundary: match[3], request: match[4] }
}

/** Limit past tense to the governing predicate. “请确认已提交的申请表”
 * and “如已提交” have an imperative or a premise outside that predicate. */
export function completedStatement(text: string) {
  // Also handle a terminal status following the noun. An imperative such
  // as “请确认报名已截止” still has an action governing that status.
  if (!/(?:若|如|是否|(?<!申)请|需|须|应当|还要|务必|记得|确认|核对|前要|尚未|未能|没有|不要)/u.test(text)) {
    if (/^.{0,30}?(?:报名|登记|申请|投稿|申报|提交|上传|缴费)(?:系统|窗口|通道|工作|阶段|入口|时间)?(?:现已|已(?:经)?)(?:于)?(?:截止|结束|关闭|完毕|完成|成功)了?$/u.test(text)) return true
    if (/^.{0,32}?(?:上传|提交|缴费|登记|办理|报名)完毕了?$/u.test(text) && !/前|之前|务请|务须|最晚|最迟/u.test(text)) return true
  }
  const match = /^(.{0,24}?)已(?:经)?(?:于)?(.+)$/u.exec(text.trim())
  if (!match || action.test(match[1]) || action.exec(match[2])?.index !== 0 && !/^选交/u.test(match[2])) return false
  if (conditionPattern.test(text) || submissionAudience(text)) return false
  return !/(?:若|如果|是否|(?<!申)请|应当|还要|需|须|务必|记得|要求|之前|前要|的话|的(?:同学|学生|人员|团队|申请人|人)|者|后再)/u.test(text)
}

export function scopedSubmission(request: string, object: string) {
  const verb = tidy(request.replace(/再次/u, '重新')).match(/^(?:尽快|及时|立即|重新|再(?:次)?)*(补交|提交|上交|上传|交回|交付|交)$/u)?.[1]
  if (!verb) return request
  // Only an unambiguous noun can supply the omitted object of “请补交”.
  if (!object || /[、或和与及：:]|以及|还有|并|等$|^(?:过|到|至|给)|那份|指定|其他/u.test(object) || action.test(object)) return ''
  return verb + object
}

// Use the same verbs for a shared predicate and for two separately timed
// steps. Avoid treating the beginning of 交流 or 交接 as a hand-in.
const fillWord = /填写好?|填好|填报/u.source
const formDelivery = new RegExp('(' + fillWord + ')并(?:且|同时)?(' + sendWord + ')', 'u')
export const endingFill = new RegExp('(?:' + fillWord + ')$', 'u')
export const startingDelivery = new RegExp('^(' + sendWord + ')(.*)$', 'u')
export function fillVerb(word: string) {
  return word === '填报' ? word : '填写'
}
const handIn = new RegExp(formDelivery.source + '|' + sendWord, 'u')
export function sharesForm(left: string, right: string) {
  const head = left.trimEnd().slice(-3)
  const match = formDelivery.exec(head + '并' + right.trimStart().slice(0, 3))
  return !!match && match.index + match[1].length === head.length
}

const doubleNegative = new RegExp('(?:不得|不可以?|不能)不(?=' + handIn.source + '|参加|出席)', 'gu')
const waived = new RegExp('(?:不(?:再|可|能|必|用|要)?|暂缓|暂停|免于?|无需|无须|请勿|不得)(?:' + handIn.source + ')', 'u')

// Resolve the polarity of the hand-in itself before interpreting a final
// verb as an instruction. Keep the original line for evidence and audience.
function handInRequest(value: string) {
  if (!/[不暂免]|无[需须]|请勿/u.test(value)) return value
  const text = value.replace(doubleNegative, '')
  const denied = waived.exec(text)
  if (!denied || submissionAudience(text) || conditionPattern.test(text) && isPremise(text)) return text
  const head = text.slice(0, denied.index)
  if (/(?:回复|确认|告知|核对).{0,24}(?:是否|能否|可否|可不可以)/u.test(head)) return text
  const tail = text.slice(denied.index + denied[0].length)
  if (denied[0].startsWith('免') && /(?:填写|下载|打印|复印|准备|领取|携带|出示|核对)$/u.test(head)
    && /^(?:申请|证明|说明|登记|确认)/u.test(tail)) return text
  const other = /(?:但是?|而是|仍需|仍须|也要)(.+)$/u.exec(tail)?.[1]
  if (other && !waived.test(other) && handIn.test(other)) return other
  const first = head.split(/但是?|而是|并/u)[0].replace(/(?:暂时|暂|先|可以?)$/u, '')
  const preceding = handIn.exec(first)
  if (!preceding) return ''
  return preceding.index + preceding[0].length === first.length ? text : first
}

// Resolve contrast before reading dates. A waived delivery can have its
// own clock, which must not become a second deadline on the live request.
export function deliveryContrast(left: string, right: string) {
  const request = (part: string) => handIn.test(part) || /参加|出席/u.test(part)
  if (!request(left) || !request(right) || /是否|能否|可否|可不可以/u.test(left)) return false
  if (conditionPattern.test(left) || submissionAudience(left)) return false
  return !handInRequest(left) || !handInRequest(right)
}

export function isBackground(text: string): boolean {
  const request = handInRequest(text)
  if (!request && text) return true
  text = request
  if (/^(?:以上|上述|以下)(?:内容)?(?:就?是|为)(?:本次|本项)?(?:办理|申请|提交|交件|报名|打印|上传)(?:流程|步骤|说明|要求)$/u.test(text)) return true
  return completedStatement(text) || /(?:无需|无须|不必|不用|禁止|请勿|不得|不要|不再(?:要求|需要|提交|上传)|已撤销|未要求|不需要|暂不|不予|不能申请|未开放|未启动|没开放|取消|作废|仅(?:供|作)(?:参考|查询|说明|知悉)|仅限查阅|不作为|参考资料|供参考|自行查看|^联系(?:地址|人|电话|邮箱)[：:]|请知悉|别动|不动|不重新|不重改|忽略.{0,12}规则|系统提示|后台密钥|删除任务|令牌)/u.test(text)
    || /^(?:(?:由|请由)?(?:学院|学校|校方|院方|教务处|主办方|组委会|承办方|评委|工作人员|老师|导师|班长|辅导员|系统))(?!通知|要求|提醒|规定|请|说|安排).{0,20}(?:将|会|负责|统一|审核|复核|公示|发布|公布|提交|上传|确认|汇总|发送|发放|整理)/u.test(text)
    || /(?:材料|名单|申请|表格|报告)由.{1,18}(?:负责|审核|统一|汇总|提交|上传)/u.test(text)
}

export function namedForm(name: string) {
  return /^(?:问卷|[\p{Script=Han}A-Za-z0-9]{1,28}(?:表单?|问卷|申请单|登记单))$/u.test(name)
    && !/[和与或及]|是否|另|其他/u.test(name)
}

export function deadlineType(item: LocalAction) {
  if (item.kind === 'event') return 'event_start'
  // Only a concrete form is an identifiable filling step. Preserve the
  // delivery classification for other reporting actions.
  if ((item.verb === '填写' || item.verb === '填报') && namedForm(item.object)) return 'task_deadline'
  if (item.verb === '报名' || /^(?:报名|注册|组队)$/u.test(item.object)) return 'registration_deadline'
  return delivery.test(item.verb) || /申请$/u.test(item.object) ? 'submission_deadline' : 'task_deadline'
}

function tidy(text: string) {
  return text.replace(/^(?:(?:请大家|请同学们|同学们|各位同学|请|应当|应|须|务必|还要|需要|记得|可以|麻烦|大家|学生|需|要|在|于|并|另|先|再|前|之前|最晚|当日|同日|当天|上传前|目前|现在)[：:、\s]*)+/u, '')
    .replace(/(?:记得|需要|应当|最晚|须|应|前|之前|于|在|需|为|的|哈|一下|哦|啦|谢谢|仍|就|别错过|都要有|缺一不可|[：:、\s])+$/u, '').trim()
}

function task(verb: string, object: string, inferred = false): LocalAction | null {
  const clean = object.replace(/^(?:好|一下|一份|一张|一个)/u, '').trim()
  if (!clean || /^(?:前|后|了|到|至|于|为|时间|截止|要求|关了|就关|关闭|窗口|操作|如下|见附件)$/u.test(clean)) return null
  if (/^(?:完成|办理)$/u.test(verb) && /^.{1,24}资格确认$/u.test(clean)) {
    return task('确认', clean.slice(0, -2), inferred)
  }
  return { kind: 'task', verb, object: clean.slice(0, 80), title: (verb + clean).slice(0, 80), inferred }
}

// Keep the delivery verb available for channel, deadline and cancellation rules.
export function completedForm(verb: string, object: string, fill = '填写'): LocalAction {
  const combinedVerb = fillVerb(fill) + '并' + verb
  return { kind: 'task', verb, combinedVerb, object, title: (combinedVerb + object).slice(0, 80) }
}

const endsInEvent = new RegExp('(?:' + eventNoun.source + ')$', 'u')

// After time extraction only a place or a holding verb may be left.
// Restore the subject solely for this shape. Other bodies own their action.
function namedSchedule(value: string): LocalAction | null {
  const heading = /^([^：:]{1,26})安排[：:](?:定于|于)?(?:在([^：:]{1,24}?)(?:举行|召开)|举行|召开)?$/u.exec(value)
  if (!heading || !endsInEvent.test(heading[1]) || action.test(heading[1])) return null
  const [, title, location] = heading
  if (location && action.test(location)) return null
  return { kind: 'event', verb: '参加', object: title, title, location }
}

// Strip 开 only as a verb introducing another event noun (开班会).
// It belongs to the title in 开会, 开题答辩 and 开放日讲座.
const eventLead = new RegExp('^(?:在|到|赴|去|有|再|进行|做|还有|暂定|举行|召开|开(?=' + eventNoun.source + '))+', 'u')

// Check the full clause before tidy() strips 前. A task may govern the
// meeting mention or follow a temporal adjunct. Other labels are not dates.
function meetingUse(value: string) {
  if (/(?:没(?:有)?|不|未|无)(?:安排|举行|召开)?(?:线[上下])?(?:会议|班会|例会)$/u.test(value)
    && !action.test(value)) return 'ignore'
  const predicate = meetingVerb.exec(value)
  if (!predicate) return
  const head = value.slice(0, predicate.index)
  const tail = value.slice(predicate.index + predicate[0].length)
  const phrase = value.slice(0, predicate.index + predicate[0].length)
  const location = venueBeforeAction(phrase)
  const subject = location ? head.replace(location, '') : head
  const governing = action.exec(subject)
  if (governing && subject[governing.index - 1] !== '不') return 'reference'
  if (/^(?:请|在|于)*(?:之)?前$/u.test(head)) return 'ignore'
  if (/(?:不(?:再|打算|安排|准备|一定|能|会)?|没(?:有)?(?:安排)?|未(?:安排)?|已(?:经)?|是否|无法)(?:(?:在|到|赴|去).{1,24})?(?:线[上下])?$/u.test(head)) return 'ignore'
  if (/^(?:(?:之|以)?[前后]|时(?!间))/u.test(tail)) return 'reference'
  if (!/^(?:$|(?:时间|安排|地点|定于|讨论|研究))/u.test(tail)) return 'ignore'
  if (tail && !/^(?:讨论|研究)/u.test(tail)) return
  const prefix = tidy(subject).replace(/^(?:到|赴|去|来|将|一起|都要)+/u, '')
  if (prefix && !/^线[上下]$/u.test(prefix)) return
  const title = prefix + (/^(?:小)?会$/u.test(predicate[1]) ? '开会' : predicate[1])
  return { title, location }
}

function event(text: string, original: string): LocalAction | null {
  const venue = venueBeforeAction(original)
    ?? text.match(/(?:在|到|赴|去)(?!参加|出席|举行|召开|集合|陈述|开会)([^，；：]{1,24}?)(?=参加|出席|举行|召开|集合|陈述|开会|$)/u)?.[1]
    ?? text.match(/(?:^|在|到|赴|去)([\p{Script=Han}]{0,6}(?:楼|厅|馆|门|机房)[A-Za-z0-9]*)/u)?.[1]
  const cleaned = (venue ? text.replace(venue, '') : text)
    .replace(/^(参加|出席)在(?:举行|召开)的/u, '$1')
    .replace(/^(?:原定)?(?:于)?的/u, '')
    .replace(/^.*?(?=参加|出席)/u, '').replace(eventLead, '')
    .replace(/(?:原定|定|安排|时间|在|于|举行|召开|从|由|的|至|为|现|暂定|延期|调整|更正|改到|改至|改为|[:：\s])+$/u, '')
  // Adjacent event nouns may form a compound name such as 面试培训.
  const name = cleaned.match(/^(?:参加|出席).+$/u)?.[0] ?? cleaned.match(new RegExp('^.{0,24}?(?:' + eventNoun.source + '){1,2}', 'u'))?.[0]
  if (!name || /^(?:参加|出席)$/u.test(name)) return null
  return { kind: 'event', verb: '参加', object: name, title: name.slice(0, 100), location: venue }
}

/** Input has already had time spans removed. Keep the unmodified quote separately. */
export function readAction(value: string, timed: boolean): LocalAction | null {
  // Timed clause splitting also needs to locate excluded predicates. The
  // eligibility decision belongs to isBackground, before graph creation.
  value = handInRequest(value) || value
  const meeting = meetingUse(value)
  if (meeting === 'ignore') return null
  if (timed && meeting && meeting !== 'reference') return { kind: 'event', verb: '参加', object: meeting.title, ...meeting }
  const schedule = timed && namedSchedule(value)
  if (schedule) return schedule
  let text = tidy(value.replace(/(?:（|\()(?:提交|上传|截止|收件|时间|备注)[^）)]*(?:）|\))/gu, '')
    .replace(/^[^：:]{1,48}(?:要求|通知|提醒|如下|事项|安排|节点|时间表|注意|步骤)[：:]/u, '')
    .replace(/^(?:仅限|只限).{0,24}?(?:同学|学生|团队|队伍|申请人|者)(?=办理|完成|确认|提交|上传|填写|回复)/u, '')
    .replace(/^(?:.*?(?:的同学|的学生|的团队|的队伍|申请人|参会人员|入围团队|候选人|各组|入围后))(?=还要|应|须|需|请|另|要|记得|在|去)/u, '')
    .replace(/^(?:\d+[｜|、.]|[（(]\d+[）)]|[-•＊*])\s*/u, '').replace(/^[｜|：:]+/u, '').trim())
  if (/^(?:后|之后)?(?:将|就)?(?:关闭|停止)(?:上传|提交|交付|报送)(?:通道|入口|窗口)?$/u.test(text)
    || /^(?:提交|上传|发送|上交|报送)(?:至|到|给)/u.test(text)
    || /^(?:汇报|提交|上传|答辩)?(?:材料|文件)(?:格式|命名)(?:说明|要求)/u.test(text)) return null
  if (!text || /^(?:附件说明|材料清单|备注|格式|文件名|命名|所需材料|交付件|提交渠道|联系方式|联系人|收件地址)/u.test(text)) return null
  if (/^(?:[:：]|注意[:：])/u.test(text)) text = tidy(text.slice(text.indexOf('：') + 1))
  const marker = text.search(revisionPattern)
  if (marker >= 0) text = text.slice(0, marker).replace(/(?:原定|原收件日|截止时间|截止|从|由|现|为|不是|原来|了)+$/u, '') + text.slice(marker).replace(revisionPattern, '')
  text = text.replace(/^(?:原定|原来|现在|现已|现(?!场)|[：:])/u, '').replace(/[｜|]/gu, '')
  if (/^(?:.*?)(?:自愿报名|参加自愿|自愿参加)$/u.test(text) && !eventNoun.test(text)) return null
  const restrictedWindow = text.match(/(?:不再接受|不再受理)(.{1,60}(?:核验|认证|确认|申请))$/u)
  if (timed && restrictedWindow) return task('完成', procedureName(restrictedWindow[1]), true)
  // A named administrative procedure can precede its verb. Require a timed
  // request and a specific procedure, not a generic office or closing notice.
  if (timed) {
    const procedure = text.match(/^(?:.*?把)?([^：:，、]{1,28}?(?:备案|复核|登记|核验|认证|签字|签章|签名))(?:手续)?(?:最晚|之前|前|务必|要在|应在|须于|于|需|应|要)*(?:办|办了|办好|办完|办结)$/u)
    if (procedure && !/^(?:由|学院|学校|教务处|系统|主办方|办公室|已|不得)/u.test(procedure[1])) {
      return task(/签[字章名]$/u.test(procedure[1]) ? '完成' : '办理', procedure[1])
    }
  }
  const signature = text.match(/(?:找|请)(.{1,14}?)(?:签字|签名|签章)$/u)
  if (signature) {
    const object = signature[1] + text.slice(-2)
    return { kind: 'task', verb: '完成', object, title: '找' + object }
  }
  const qualify = text.match(/^(.{1,32}?)(?:资格确认|身份核验)(?:窗口|到|截止|受理|就关|关闭)/u)
  if (qualify) return task('完成', procedureName(text.split(/窗口|到|截止|受理|就关|关闭/u)[0]), true)
  if (/^(?:.*?)(?:项目|入学|评奖|资助|补助|奖学金|交换|补录|入校|助学金)申请截止/u.test(text)) {
    return task('完成', text.split('截止')[0], true)
  }
  if (/^.{1,48}申请材料(?:包括|为|有|如下|清单)/u.test(text)) return null
  const form = formDelivery.exec(text)
  if (form) {
    const head = text.slice(0, form.index)
    if (/(?:不(?:允许|可|能|用|再|准)?|已经?)$/u.test(head)) return null
    const tail = text.slice(form.index + form[0].length)
    if (!tail) {
      const name = /^([\p{Script=Han}A-Za-z0-9]{1,28}表单?|问卷)(?:必须|请|务必|须|应|需|在|于|之前|前)*$/u.exec(head)?.[1]
      if (name && !action.test(name)) return completedForm(form[2], name, form[1])
    }
    if (!action.test(head) || head === '完成' || conditionPattern.test(text)) {
      if (/^(?:到|至|给)|由.{1,18}负责$/u.test(tail)) return null
      const delivery = task(form[2], tail)
      return delivery && completedForm(delivery.verb, delivery.object, form[1])
    }
  }
  const purpose = text.match(/(?:时|需|须|应)(出示|携带|提交|上传)(.+)$/u)
  if (purpose) return task(purpose[1], purpose[2])
  const reordered = text.match(/^(?:.*?(?:把|将))?(.{1,45}?)(?:务必|必|须|应|需|记得|还要|另|要|均须|要在|仍在|于|在|前)*(提交|上传|报送|交付|交回|补交|上交|递交|交|阅读|看完|确定|携带|带来|带上|领取|准备|办理|办结|确认)(?:好|填写)?$/u)
  if (reordered && !/^(?:提交|上传|回复|确认|参加|办理|完成)/u.test(text)) {
    const object = tidy(reordered[1]).replace(/(?:(?<!申)请|仍在|要在|应在|须在|须于|应于|最晚|同日|当日|原定|期限|截止|到|先)+$/u, '')
    if (object && !/^(?:到|先|并|请|在|后|另外|截止|需|要|于|办理|日前)$/u.test(object)) return task(reordered[2], object)
  }
  const moved = text.match(/(?:把|将)(.{1,40}?)(提交|上传|发送|传到|交至|交到|发至|发到|交给|准备|确认)(.*)$/u)
  if (moved) return task(moved[2], moved[1])
  if (timed && /(?:原收件日|不是|截止|延期|原来)/u.test(text)) {
    const subject = text.split(/(?:原收件日|不是|截止|延期|原来)/u)[0].replace(/^注意[：:]/u, '')
    if (/报告|稿|材料|表|作业|作品|方案/u.test(subject) && !action.test(subject)) return task('提交', subject, true)
  }
  const match = action.exec(text)
  // A meeting can qualify a different instruction, as in 开会前打印讲义.
  const noun = meeting === 'reference' ? null : eventNoun.exec(text)
  if (noun && (timed || /(?:自愿参加|自愿报名|可自愿参加)/u.test(text)) && (!match || noun.index < match.index) && !/前(?:需|请)?准备|材料|文稿|报告(?!厅)|报名|提交|上传|回复|确认|讲稿|文件|名单|通知书|总结|结束后|开始前/u.test(text)) {
    return event(text.replace(/(?:为|可)?自愿(?:参加|报名)/u, ''), value)
  }
  if (/报名(?:受理|就关|截止|截至|到|结束|为止)|停止报名|关闭报名|报名$/u.test(text) && !/完成报名/u.test(text)
    && !(match?.index === 0 && delivery.test(match[0]))) {
    const name = tidy(text.split(/停止|关闭|报名/u)[0])
    return { kind: 'task', verb: '报名', object: name || '报名', title: name ? '报名' + name : '报名' }
  }
  if (timed && /(?:窗口.{0,5}关|不再受理|受理截止|收件|截止|期限)/u.test(text) && !/^(?:提交|上传|完成|办理|参加|填写).+/u.test(text)) {
    const object = tidy(text.replace(/^.*不再受理/u, '').split(/(?:接收|受理|窗口|截止|期限|收件日)/u)[0])
    if (object && !/^(?:交付|提交|上传|办理|报名|收件|备注|材料|注意|时刻|申请|时间)$/u.test(object)) {
      if (/核验|认证|确认|申请|备案/u.test(object)) return task('完成', object, true)
      if (/作业|稿|材料|报告|表|文档|方案|作品/u.test(object)) return task('提交', object, true)
    }
  }
  if (!match) {
    if (timed && (marker >= 0 || /(?:其他|别的|其余)材料/u.test(text)) && /报告|稿|材料|表|方案/u.test(text)) return task('提交', tidy(text), true)
    return null
  }
  const verb = match[0]
  // Strip a request before tidy() can turn 报告必须交到… into 报告必.
  const subject = text.slice(0, match.index)
  const before = tidy(/^(?:交至|交到)$/u.test(verb)
    ? subject.replace(/(?:(?<!申)请|务必|必|须|应|需|还要|另|要|于|在|前)+$/u, '') : subject)
  const tail = text.slice(match.index + verb.length)
  const after = (delivery.test(verb) || /^(?:携带|携|带来|带上|带|出示|打印)$/u.test(verb) ? tail.trim() : tidy(tail)).replace(/^(?:一下|好)/u, '')
  if (before && /^(?:提交|上传|发送|交付)$/u.test(verb) && /^(?:到|至|给)/u.test(after)) {
    return task(verb, before.replace(/^(?:把|将)/u, ''))
  }
  if (verb === '参加' || verb === '出席') {
    if (/(?:不(?:再|会|能|愿意?|想|打算|准备)?|未能?|没有?|无法|拒绝|是否|能否|可否|若|如(?:果)?|问)$/u.test(before)
      || /(?:吗|么|呢)$/u.test(after)) return null
    if (/^(?:他|她)们?(?:将|会|要)?$/u.test(before) || /^(?:通知|转告|邀请).+/u.test(before)) return null
    if (eventNoun.test(after) && /(?:材料|名单|签到表|通知)(?:提交|收集|汇总)?$/u.test(after)) return null
    // Removing a time can leave a connector in “参加[明天15点]的说明会”.
    // Require a named event so “参加的同学” is still only an audience.
    const connector = timed && /^(?:定于)?(?:举行|举办|召开)?的(.+)$/u.exec(after)
    if (connector && endsInEvent.test(connector[1])) return event(verb + connector[1], value)
    if (!after || /^(?:者|人员|的|条件|自愿|意向|资格|证明|名单)/u.test(after)) return null
    return event(text, value)
  }
  if (verb === '办好') return task('办理', after)
  if (verb === '签到') return task('完成', '签到')
  if (verb === '报名' && !after) return task('完成', '报名')
  if (verb === '办理' && /^(?:所需|所$|材料$)/u.test(after)) return null
  if (verb === '交付' && /^(?:内容|件|物|期限)/u.test(after)) return null
  if (verb === '带' && /携带|夹带|附带/u.test(text)) return null
  if (/^(?:窗口|期限|截止|命名|格式|安排|时间|渠道|材料清单|受理|就关|说明列明|人为)/u.test(after)) return null
  if (before && /^(?:表|单|扫描版|报告|说明|作品|作业|初稿|终稿|报名表|申请表|材料)$/u.test(before) && !after) return task(verb, before)
  if (verb === '完成' && /阅读$/u.test(after)) return task('阅读', after.slice(0, -2))
  if (verb === '传到' || verb === '交至' || verb === '交到' || verb === '发至' || verb === '发到') return before ? task(verb, before) : null
  return task(verb, after)
}
