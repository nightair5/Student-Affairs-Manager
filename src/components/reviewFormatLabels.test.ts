import { describe, expect, it } from 'vitest'
import { buildLocalRecognition } from '../recognition/pipeline'
import { reviewFormatLabels } from './reviewFormatLabels'

function read(text: string) {
  const result = buildLocalRecognition({
    content: text, sourceType: 'text', sourceTitle: '匿名通知', timezone: 'Asia/Shanghai',
    referenceTime: new Date('2026-03-08T00:00:00Z'), projects: [],
  })
  return result.materials.map(file => reviewFormatLabels(file, result.evidence, text))
}

describe('确认材料时只转述可核对的格式组合', () => {
  it.each([
    ['请提交报名表（PDF或DOCX）和成绩单（PDF）。', 'PDF或DOCX'],
    ['请提交PDF和DOCX格式的报名表。', 'PDF和DOCX'],
    ['请提交报名表(PDF 或 DOCX)。', 'PDF 或 DOCX'],
    ['请提交报名表（PDF、DOCX任选其一）。', 'PDF、DOCX任选其一'],
  ])('保留格式短语原字和间隔 %s', (text, phrase) => {
    expect(read(text)[0]).toEqual(['原文“' + phrase + '”'])
  })

  it('单格式保持原样，格式与签字要求混排时不重写要求', () => {
    expect(read('请提交成绩单（PDF）。')).toEqual([['PDF']])
    expect(read('请提交报名表（PDF或DOCX），报名表需签字。'))
      .toEqual([['PDF、DOCX、报名表需签字（请核对原文）']])
  })

  const file = { name: '报名表', formatRequirements: ['PDF', 'DOCX'], evidenceIds: ['a'] }
  const fallback = ['格式涉及 PDF、DOCX（请核对原文）']
  it('无明确连接词或同一引文有多组格式时请用户核对', () => {
    expect(read('请提交报名表（PDF、DOCX）。')).toEqual([fallback])
    expect(read('请提交报名表（PDF或DOCX）和成绩单（JPG和PNG）。'))
      .toEqual([fallback, ['格式涉及 JPG、PNG（请核对原文）']])
  })

  it.each([
    '请提交报名表（PDF或DOCX）和报名表。',
    '请提交入围报名表（PDF或DOCX）。',
    '请提交报名表和成绩单（PDF或DOCX）。',
    '请提交报名表（PDF或DOC）。',
    '请提交PDF或DOCX格式的报名表样本。',
    '请提交报名表（PDF或DOCX），格式改为PDF。',
  ])('不要跨材料、字段或更正猜测 %s', quote => {
    expect(reviewFormatLabels(file, [{ id: 'a', quote }], quote)).toEqual(fallback)
  })

  it.each([
    ['报名表（PDF或DOCX）', '请提交入围报名表（PDF或DOCX）。'],
    ['请提交PDF或DOCX格式的报名表', '请提交PDF或DOCX格式的报名表样本。'],
  ])('截断的依据不能使名称误匹配 %s', (quote, source) => {
    expect(reviewFormatLabels(file, [{ id: 'a', quote }], source)).toEqual(fallback)
  })

  it('缺少依据、无法定位、重复或冲突的引文均不冒充原文', () => {
    const quote = '请提交报名表（PDF或DOCX）'
    const refs = [{ id: 'a', quote }]
    expect(reviewFormatLabels(file, [], quote)).toEqual(fallback)
    expect(reviewFormatLabels(file, refs, '')).toEqual(fallback)
    expect(reviewFormatLabels(file, refs, quote + '。' + quote)).toEqual(fallback)
    const other = '另交报名表（PDF和DOCX）'
    expect(reviewFormatLabels({ ...file, evidenceIds: ['a', 'b'] }, [...refs, { id: 'b', quote: other }], quote + '。' + other))
      .toEqual(fallback)
    expect(reviewFormatLabels(file, [{ id: 'b', quote }], quote)).toEqual(fallback)
  })
})
