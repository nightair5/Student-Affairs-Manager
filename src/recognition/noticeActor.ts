import { candidateAudience, conditionPattern, submissionAudience } from './localActions'

export type NoticeActor = {
  role: 'staff' | 'students' | 'restricted' | 'unspecified'
  text: string
  mention?: string
}

const staff = /^(?:(?:全体|各位|所有)(?=指导教师|指导老师|教师|老师|导师|评委|工作人员))?(?:学院|学校|校方|院方|教务处|组委会|主办方|承办方|工作人员|评委|指导教师|指导老师|任课教师|教师|老师|导师|辅导员)/u
const directive = /^(?:已经|已|将|现)?(?:统一)?(?:要求|提醒|通知|安排|规定|组织|请)[：:]?/u
const allStudents = /^(?:(?:全体|所有|各位|各班)(?:同学们?|学生)|同学们?|(?:所有人|全员|大家|学生|(?:普通|其他|其余)(?:同学|学生))(?=$|请|须|应|需|务必|于|在|前|之前|由|提交|上传|核对|确认|填写|参加|完成))/u
const registrant = /^(?:仅限|只限|限|仅|全体|所有|各位)?(?:已|未)?报名者(?=$|均|都|要|还|请|务必|须|需|应|于|在|先|可|参加|出席|提交|上传|核对|确认|填写)/u
const restricted = /^(?:仅限|仅|只有|限)?(?:入围|入选|晋级|已报名|已录用|未入围|未入选|未晋级|未报名)(?:团队|队伍|选手|学生|同学|者)/u

// A schedule labelled by a selection outcome does not establish that the
// reader was selected. An explicit attendance request is handled separately.
export function selectionSchedule(title: string, role: NoticeActor['role']) {
  return role === 'unspecified' && !/^(?:参加|出席)|全员|全体|所有人/u.test(title)
    && /(?:入围|晋级|入选)(?:现场|线上|线下)?(?:答辩|面试|陈述)$/u.test(title)
}

export function allMustAttend(line: string) {
  return /^(?:须|需|请|要求)?(?:(?:全体|所有)(?:同学|学生)|全员|所有人)(?:均|都)?(?:务必|必须|须|需|要|应)?(?:参加|出席)$/u.test(line)
}

// Date spans have been removed. “于…前由” and “在…之前由” can remain.
function subject(text: string) {
  return text.replace(/^(?:并|另|随后)?(?:请|应|须|需)?(?:最晚|截至)?(?:于|在)?(?:之前|前)?(?:由)?/u, '')
}

function staffDuty(text: string) {
  const office = staff.exec(text)
  if (!office) return
  const body = text.slice(office[0].length)
  // “指导教师意见表” and “指导教师签字后的申请表” are not assignments.
  if (/^(?:核对|确认|审核|复核|签字|盖章)(?:(?:过|通过|完毕|后)?的|表|单|书|页|函)/u.test(body)) return
  if (/^(?:将|已|负责|统一|应当|还要|需|须|应|务必|于|在|之前|前)*(?:(?:回复|告知)$|参加|出席|提交|上交|上传|发送|发放|报送|递交|核对|确认|复核|审核|汇总|收集|整理|公布|公示|发布|填写|填报|完成|分发|评审|评分)(?!的)/u.test(body)
    || /^(?:将|会|负责|统一|需|须|应|要|务必|可以?)*(?:携带|自带|带)(?!的)/u.test(body)
    || /^(?:负责|需|须|应|统一)(?:于|在)?(?:之前|前)?(?:签字|盖章)/u.test(body)) return body
}

/** Resolve one clause only. Keep the unmodified source outside this function for evidence.
 * A speaker is stripped only where a distinct addressee or condition is explicit. */
export function noticeActor(text: string): NoticeActor {
  const head = subject(text)
  const speaker = staff.exec(head)
  const said = speaker && directive.exec(head.slice(speaker[0].length))
  const addressed = speaker && said ? subject(head.slice(speaker[0].length + said[0].length)) : head
  const general = allStudents.exec(addressed)
  const limited = registrant.exec(addressed) ?? restricted.exec(addressed)
  const audience = general ?? limited
  const body = audience ? addressed.slice(audience[0].length) : addressed
  if (speaker && said?.[0] === '请' && !audience && /^(?:工作人员|评委|指导教师|任课教师)$/u.test(speaker[0])
    && /(?:汇总表|评审记录|意见表|评语表|获奖名单)$/u.test(body)) return { role: 'staff', text }
  const duty = staffDuty(subject(body.replace(/^的/u, '')))
  if (duty) {
    // A prior approval can govern a student request within the same clause.
    const handoff = /^(?:审核通过|复核通过|确认意见|确认|核对)(?:之)?后((?:再|请|由|学生|全体|入围|同学).+)$/u.exec(duty)
    if (handoff && !staffDuty(subject(handoff[1]))) return { role: 'restricted', text: handoff[1] }
    return { role: 'staff', text }
  }
  if (!body) return { role: 'unspecified', text }
  if (general) return { role: 'students', mention: general[0], text: /请.{1,14}(?:签字|签名)$/u.test(body) ? text : body }
  if (limited || conditionPattern.test(addressed) || submissionAudience(addressed) || candidateAudience(addressed)) {
    return { role: 'restricted', mention: limited?.[0], text: addressed }
  }
  return { role: 'unspecified', text }
}

export function roleHeading(line: string): NoticeActor['role'] | undefined {
  const head = line.replace(/[：:]$/u, '').trim()
  if (staff.exec(head)?.[0] === head) return 'staff'
  if (allStudents.exec(head)?.[0] === head) return 'students'
  if (registrant.exec(head)?.[0] === head || restricted.exec(head)?.[0] === head) return 'restricted'
}
