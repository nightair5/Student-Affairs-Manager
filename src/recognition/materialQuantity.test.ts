import { describe, expect, it } from 'vitest'
import { createExtractionDraft } from '../lib/workspace'
import { inspectMaterialRename, resolveMaterialRename } from './materialRename'
import { buildLocalRecognition, recognitionToLegacySuggestions } from './pipeline'
import { isRecognitionResult } from './schema'

const now = '2026-03-08T00:00:00.000Z'

function recognize(content: string) {
  const result = buildLocalRecognition({
    content, sourceType: 'text', sourceTitle: '匿名通知',
    referenceTime: new Date(now), timezone: 'Asia/Shanghai', projects: [], tasks: [],
  })
  expect(isRecognitionResult(result)).toBe(true)
  return result
}

describe('明示的交件份数', () => {
  it.each([
    ['报名表一式两份', '报名表', 2],
    ['登记表一式2份', '登记表', 2],
    ['申请表2份', '申请表', 2],
    ['身份证复印件一式三份', '身份证复印件', 3],
    ['实习总结一式三份', '实习总结', 3],
    ['报名表（一式两份）', '报名表', 2],
    ['推荐信(3份)', '推荐信', 3],
    ['一式两份的协议书', '协议书', 2],
    ['纸质版报名表一式两份', '纸质版报名表', 2],
    ['成绩单，一式两份', '成绩单', 2],
    ['登记表一式 2 份', '登记表', 2],
  ] as const)('把 %s 的数量、名称和日期归给同一交件', (object, name, quantity) => {
    const quote = '请于4月7日前递交' + object
    const result = recognize(quote + '。')
    expect(result.standaloneTasks).toHaveLength(1)
    const task = result.standaloneTasks[0]
    expect(task).toMatchObject({ selected: true, inferenceLevel: 'explicit' })
    expect(result.materials).toHaveLength(1)
    const material = result.materials[0]
    expect(material).toMatchObject({ name, quantity, selected: true, required: true, relatedTaskTempIds: [task.tempId] })
    expect(result.evidence.some(e => material.evidenceIds.includes(e.id) && e.quote === quote)).toBe(true)
    expect(result.timePoints[0]).toMatchObject({
      normalizedValue: '2026-04-07', relatedMaterialTempIds: [material.tempId], relatedTaskTempIds: [task.tempId],
    })
  })

  it.each(['报名表（PDF）一式两份', '报名表一式两份（PDF）', 'PDF格式的报名表一式两份'])('份数不改变单个格式 %s', object => {
    const result = recognize('请提交' + object + '。')
    expect(result.materials).toHaveLength(1)
    expect(result.materials[0]).toMatchObject({ name: '报名表', quantity: 2, formatRequirements: ['PDF'] })
  })

  it('末尾份数不让书面作业丢失前置格式', () => {
    const result = recognize('请于4月7日前提交PDF格式的实习总结一式两份。')
    expect(result.materials).toHaveLength(1)
    expect(result.materials[0]).toMatchObject({ name: '实习总结', quantity: 2, formatRequirements: ['PDF'] })
  })

  it('保留格式、渠道和逐字依据，仅在用户选择换成新材料时解除要求', () => {
    const quote = '请于4月7日前提交报名表（PDF）一式两份至教务处'
    const result = recognize(quote + '。')
    const draft = createExtractionDraft('anonymous', recognitionToLegacySuggestions(result), now, result)
    const item = draft.items[0]
    expect(item.suggestion.materials).toEqual(['报名表'])
    const names = ['活动报名表']
    const check = inspectMaterialRename(draft, item.id, names)
    expect(check).toMatchObject({ quantity: 2, formatRequirements: ['PDF'], submissionChannel: '教务处' })
    const changed = (choice: 'rename' | 'replace') =>
      resolveMaterialRename(draft, item.id, names, choice, now, check).recognitionResult!.materials[0]
    expect(changed('rename')).toEqual({ ...result.materials[0], name: names[0] })
    expect(result.evidence.find(e => changed('rename').evidenceIds.includes(e.id))?.quote).toBe(quote)
    expect(changed('replace')).toMatchObject({ name: names[0], quantity: null, formatRequirements: [], submissionChannel: null, evidenceIds: [] })
  })

  it.each([
    '请提交报名表和成绩单一式两份。', '请提交报名表、成绩单各两份。', '请提交报名表或申请表一式两份。',
    '请提交两份不同的推荐信。', '请提交2份报名表。', '请提交两份报告。', '请提交报名表，纸质版和电子版各一份。',
    '请提交报名表（PDF或DOCX）。', '请提交PDF和DOCX两种格式的报名表。', '请提交电子版和纸质版报名表一式两份。',
    '请提交报名表一式两份，改为三份。', '请提交报名表一式两份。报名表更正为一式三份。',
    '请提交报名表两份或三份。', '请提交报名表至少两份。', '请提交报名表一式0份。', '请提交报名表101份。',
    '请提交报名表第2份。', '请提交报名表2到3份。', '请提交报名表两三份。', '请提交报名表打印2份。',
    '请提交报名表一式两份，改为3。', '请提交报名表一式两份，另需电子版。', '请提交报名表（PDF或DOCX）一式两份。',
    '请填写报名表一式两份。', '请准备报名表一式两份。', '可自愿提交报名表一式两份。', '如需参评请提交报名表一式两份。',
    '请问要提交报名表一式两份吗？', '无需提交报名表一式两份。', '请提交报名表。附件示例一式两份。',
  ])('不把范围不清的数量、版本数或非交件写成确定份数 %s', content => {
    expect(recognize(content).materials.every(item => item.quantity === null)).toBe(true)
  })
})
