import { describe, expect, it } from 'vitest'
import { extractLocalTimes } from './localTime'
import { bindFormatObjects } from './scopeObject'

const referenceTime = new Date('2026-03-08T08:00:00+08:00')

function bind(source: string) {
  let end = 0
  const clauses = Array.from(source.matchAll(/[^，,；;。！!？?\r\n]+/gu), token => {
    const start = token.index
    const breakBefore = source.slice(end, start)
    end = start + token[0].length
    return { start, end, breakBefore, text: token[0] }
  })
  return bindFormatObjects(clauses, text => extractLocalTimes(text, referenceTime, 'Asia/Shanghai'))
}

describe('binding an omitted object to its delivery verb', () => {
  it.each([
    ['学术海报应采用A1竖版PDF格式，并按“学号-姓名”命名，于10月20日21:00前上传。', '上传', '学术海报', ['A1', '竖版', 'PDF'], ['学号-姓名']],
    ['海报要A1竖版PDF，名字写“学号-姓名”，10月20日21:00前传上去。', '传', '海报', ['A1', '竖版', 'PDF'], ['学号-姓名']],
    ['实验报告须使用 DOCX 格式，请在明晚八点前提交。', '提交', '实验报告', ['DOCX'], []],
    ['调研方案需用PDF格式，文件名为“班号_组号”，周五前上交。', '上交', '调研方案', ['PDF'], ['班号_组号']],
    ['讲座摘要必须采用 A4 横版，9月1日之前报送。', '报送', '讲座摘要', ['A4', '横版'], []],
  ] as const)('keeps object, exact source and constraints for %s', (source, verb, object, format, naming) => {
    const output = bind(source)
    expect(output).toHaveLength(1)
    expect(output[0].delivery).toEqual({ verb, object, format, naming })
    expect(source.slice(output[0].start, output[0].end)).toBe(source.slice(0, -1))
    expect(output[0].text).toBe(source.slice(source.lastIndexOf('，') + 1, -1))
  })

  it.each([
    '学术海报应采用A1竖版PDF格式，并按“学号-姓名”命名。',
    '海报要PDF，10月20日仅公布上传格式。',
    '报告需用PDF，明日前无需上传。',
    '报告需用PDF，老师将于明日前上传。',
    '海报要PDF，明天前上传答辩材料。',
    '参考海报要PDF，明天前上传。',
    '附件中的报告要PDF，明天前上传。',
    '海报模板文件须使用PDF，明天前提交。',
    '示例报告须使用PDF，明天前上传。',
    '汇报材料格式说明要PDF，明天前上传。',
    '报告和海报须使用PDF，明天前上传。',
    '海报、作品要PDF，明天前上传。',
    '报告或海报要PDF，明天前上传。',
    '报告要PDF，海报要PNG，明天前提交。',
    '报告要PDF，学生证另附，明天前上传。',
    '报告要PDF，说明详见附件，明天前上传。',
    '报告要PDF，按要求命名，明天前上传。',
    '报告要PDF。明天前提交。',
    '报告要PDF；明天前提交。',
    '报告要PDF，\n明天前提交。',
    '报告要PDF，提交时间待定。',
    '报告要PDF，明天至周五前上传。',
    '报告要PDF，明天前上传至学院网站。',
    '报告要PDF，明天后停止上传。',
    '无需制作海报要PDF，周一前上传。',
    '完成调研报告要PDF，周五前提交。',
    '上传申请表要PDF，周五前提交。',
    '若入围，海报要PDF，明天前上传。',
    '可选资料要PDF，明天前上传。',
    '学校负责海报要PDF，明天前上传。',
    '辅导员的报告要PDF，明天前上传。',
    '未入围学生的报告要PDF，明天前上传。',
    '任选海报要PDF，明天前上传。',
    '若入选报告要PDF，明天前上传。',
    '报送海报需用PDF，明天前提交。',
    '文件要PDF，明天前上传。',
    '材料要PDF，明天前上传。',
    '报告要PDF，按“附件2”，明天前上传。',
    '往年报告要PDF，明天前上传。',
    '讲座报告要PDF，明天前提交，或按需携带纸质版。',
  ])('does not infer an object in %s', source => {
    expect(bind(source).some(piece => piece.delivery)).toBe(false)
  })

  it('does not borrow a previous task or leak an object to the next task', () => {
    const source = '请报名。调查报告要PDF，周四前提交。请在周五前上传录音。'
    const pieces = bind(source)
    expect(pieces.map(piece => piece.delivery?.object)).toEqual([undefined, '调查报告', undefined])
    expect(source.slice(pieces[1].start, pieces[1].end)).toBe('调查报告要PDF，周四前提交')
    expect(pieces[1].breakBefore).toBe('。')
  })
})
