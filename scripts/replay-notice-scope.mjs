// Run from the repository root with npx --no-install vite-node scripts/replay-notice-scope.mjs
// Synthetic local regressions only. No connection to a provider, workspace or evaluation dataset.
import assert from 'node:assert/strict'
import { buildLocalRecognition } from '../src/recognition/pipeline.ts'
import { tasksOf } from '../src/recognition/reviewFacts.ts'

const verbs = ['交', '提交', '上交', '上传']
const forms = ['报名表', '成绩单', '调研报告', '申请书', '登记表', '作品集']
const joins = ['和', '、', '及']
const orders = [false, true]
const sizes = new Map()
const failures = []
let total = 0

function check(section, source, verify) {
  sizes.set(section, (sizes.get(section) ?? 0) + 1)
  total++
  try {
    const result = buildLocalRecognition({
      sourceType: 'text', sourceTitle: '匿名通知', content: source, projects: [], tasks: [],
      referenceTime: new Date('2026-03-08T00:00:00Z'), timezone: 'Asia/Shanghai',
    })
    assert.ok(result.evidence.every(ref => source.includes(ref.quote)), '引文与原文不符')
    verify({ ...result, tasks: tasksOf(result) })
  } catch (error) {
    failures.push({ section, source, error: String(error.message).slice(0, 250) })
  }
}

// Only count a scenario as passing when its own assertions and source checks all pass.
function* product(first, ...rest) {
  for (const value of first) {
    if (!rest.length) yield [value]
    else for (const tail of product(...rest)) yield [value, ...tail]
  }
}

function quoted(result, row, text) {
  return result.evidence.some(e => row.evidenceIds.includes(e.id) && e.quote.includes(text))
}

function handoff(result, title, name, value, selected = true, timeSelected = selected) {
  const task = result.tasks.find(t => t.title === title)
  const file = result.materials.find(m => m.name === name)
  const time = result.timePoints.find(p => p.normalizedValue === value)
  assert.ok(task && file && time, '缺少任务、材料或日期')
  assert.equal(task.selected, selected)
  assert.equal(file.selected, selected)
  assert.equal(time.selected, timeSelected)
  assert.deepEqual(task.materialTempIds, [file.tempId])
  assert.deepEqual(task.timePointTempIds, [time.tempId])
  assert.deepEqual(file.relatedTaskTempIds, [task.tempId])
  assert.deepEqual(time.relatedTaskTempIds, [task.tempId])
  assert.deepEqual(time.relatedMaterialTempIds, [file.tempId])
  return { file, time, task }
}

const pad = n => String(n).padStart(2, '0')
const full = date => date.replace('-', '年').replace('-', '月') + '日'
const clock = h => h ? 'T' + h + ':00+08:00' : ''
const hours = [['', ''], ['17点', '17:00'], ['中午12点半', '12:30']]
const move = (date, days) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10)
const monthLabels = ['安排：', '份日程：', '工作安排如下：', '时间表：']
for (const [year, month, suffix, join, ordered, day] of product(
  [2027, 2028], Array.from({ length: 12 }, (_, i) => i + 1), monthLabels, ['，', '；', '。', '\n'], orders, [7, 15, 25],
)) {
  const label = year + '年' + month + '月' + suffix
  const lines = [day + '日17点前提交报名表', (day + 1) + '号12点前上传授权书', (day + 2) + '日14点参加答辩']
  const content = lines.map((s, i) => ordered ? '一二三'[i] + '、' + s : s).join(join)
  check('P59 月历标题', label + (join === '\n' ? join : '') + content, r => {
    const items = [...r.tasks, ...r.events]
    assert.deepEqual(items.map(t => t.title), ['提交报名表', '上传授权书', '参加答辩'])
    assert.ok(items.every(t => t.selected))
    assert.deepEqual(r.materials.map(m => m.name), ['报名表', '授权书'])
    assert.equal(r.timePoints.length, 3)
    r.timePoints.forEach((point, i) => {
      assert.equal(point.normalizedValue, year + '-' + pad(month) + '-' + pad(day + i) + clock([17, 12, 14][i] + ':00'))
      assert.ok(point.selected && r.evidence.some(e => point.evidenceIds.includes(e.id) && e.quote === label))
    })
  })
}

const directions = [
  ['顺延至', 1], ['顺延到', 1], ['延期至', 1], ['推迟到', 1], ['延长至', 1], ['延后到', 1],
  ['延迟至', 1], ['提前至', -1], ['提前到', -1], ['改为', 0], ['调整到', 0],
]
for (const [[change, sign], name, verb, prefix, kind] of product(
  directions, ['报告', '申请表', '初稿'], ['交', '提交', '上传'], ['', '截止', '截止时间', '截止日期'], ['晚', '早', '问', '否'],
)) {
  const held = (kind === '晚' && sign < 0) || (kind === '早' && sign > 0)
  const original = kind === '问' || kind === '否'
  const value = held ? null : '2026-04-' + (original ? '10' : kind === '早' ? '08' : '12') + clock(original ? '17:00' : '14:00')
  const clause = prefix + (kind === '否' ? '不会' : '') + change + (kind === '早' ? '8' : '12') + '日14点'
  check('P60 更正方向', '请于4月10日17点前' + verb + name + '，' + clause + (kind === '问' ? '？' : '。'), r => {
    assert.equal(r.standaloneTasks.length, 1)
    assert.equal(r.events.length, 0)
    assert.ok(r.tasks[0].selected && r.tasks[0].title === verb + name)
    assert.deepEqual(r.materials.map(m => m.name), [name])
    assert.deepEqual(r.timePoints.map(p => [p.normalizedValue, p.selected]), [[value, !held]])
  })
}

const subjects = ['成绩单', '登记表', '申请书', '初稿', '课程作业', '讲义', '论文摘要', '课程报告', '调研记录', '海报']
for (const [verb, a, b, suffix] of product(verbs, subjects, subjects, ['截止4月20日', '4月20日截止', '期限为4月20日', '4月20日前'])) {
  check('P61 省略动作', '请' + verb + a + '，' + b + suffix + '。', r => {
    const same = a === b
    assert.equal(r.tasks.length, same ? 1 : 2)
    assert.equal(r.materials.length, r.tasks.length)
    assert.equal(r.events.length, 0)
    assert.equal(r.timePoints.length, 1)
    assert.ok(r.tasks[0].selected && r.tasks[0].title === verb + a && r.materials[0].name === a)
    if (!same) {
      assert.equal(r.tasks[0].timePointTempIds.length, 0)
      assert.equal(r.tasks[1].inferenceLevel, 'strong_inference')
    }
    handoff(r, verb + b, b, '2026-04-20', same)
  })
}

function exactCount(r, tasks, files = tasks, dates = tasks) {
  assert.deepEqual([r.tasks.length, r.materials.length, r.timePoints.length, r.events.length], [tasks, files, dates, 0])
}

function dated(name, date, style) {
  if (style === '后置') return name + date + '截止'
  if (style === '前') return name + date + '前'
  return name + (style === '期限' ? '期限为' : '截止') + date
}

const pieces = ['报名表', '成绩单', '调研报告', '初稿', '终稿', '申请书']
const aprilPair = (a, b) => [
  [a, '4月7日17点', '2026-04-07T17:00:00+08:00'],
  [b, '4月20日14点', '2026-04-20T14:00:00+08:00'],
]
for (const [a, b, verb, join, reverse, style] of product(pieces, pieces, verbs, joins, orders, ['截止', '前', '期限', '后置'])) {
  if (a === b) continue
  const pair = aprilPair(a, b)
  const lines = pair.map(([name, date]) => dated(name, date, style))
  check('P63 双材料各自期限', '请' + verb + a + join + b + '，' + (reverse ? lines.reverse() : lines).join('，') + '。', r => {
    exactCount(r, 2)
    for (const [name, date, value] of pair) {
      const { task, time } = handoff(r, verb + name, name, value)
      assert.equal(task.inferenceLevel, 'explicit')
      assert.ok(quoted(r, time, date))
    }
  })
}

const choices = [
  ['选交', '交', false], ['可选交', '交', false], ['可以选交', '交', false], ['自愿交', '交', false],
  ['另交', '交', true], ['另提交', '提交', true], ['另上传', '上传', true],
]
for (const [first, name, [word, verb, required], end] of product(
  ['请提交报名表', '请上传论文', '请交报告'], ['成绩单', '授权书', '身份证明', '调研报告', '海报', '登记表', '申请书', '证明信'],
  choices, ['截止4月20日', '期限为4月20日', '4月20日截止', '的截止时间为4月20日', '4月20日前截止'],
)) {
  check('P66 选交与另交', first + '，' + word + name + end + '。', r => {
    exactCount(r, 2, 2, 1)
    assert.equal(r.tasks[0].title, first.slice(1))
    assert.ok(r.tasks[0].selected && !r.tasks[0].timePointTempIds.length)
    const { task, file } = handoff(r, verb + name, name, '2026-04-20', required)
    assert.equal(task, r.tasks[1])
    assert.equal(file, r.materials[1])
    assert.equal(task.inferenceLevel, required ? 'explicit' : 'optional_suggestion')
    assert.equal(file.required, required)
  })
}

function revised(r, verb, name, value) {
  exactCount(r, 1)
  const { time } = handoff(r, verb + name, name, value, true, value !== null)
  if (value === null) assert.ok(time.needsConfirmation)
  return time
}

const submissions = [['提交', '论文'], ['上传', '成绩单'], ['上交', '实验报告'], ['交', '申请书']]
const offsets = [['一天', 1], ['两天', 2], ['十二天', 12], ['3个自然日', 3], ['一个工作日', null]]
for (const [[verb, name], date, [word, days], shift, [label, h]] of product(
  submissions, ['2027-01-01', '2026-04-30', '2026-12-31', '2028-02-28', '2027-02-28', '2027-03-01'],
  offsets, ['提前', '顺延', '推迟', '截止延后', '截止日期延期'], hours,
)) {
  const value = days === null ? null : move(date, shift === '提前' ? -days : days) + clock(h)
  const line = '请于' + full(date) + label + '前' + verb + name + '，' + shift + word
  check('P67 自然日与工作日', line + '。', r => {
    const time = revised(r, verb, name, value)
    assert.ok(r.evidence.some(e => time.evidenceIds.includes(e.id) && e.quote === line))
  })
}

for (const [a, b, verb, join, reverse, style, split] of product(
  forms, forms, ['交', '提交', '上交'], joins, orders, ['交至', '提交到'], orders,
)) {
  if (a === b) continue
  const pair = aprilPair(a, b)
  const destinations = ['教务处', '学院办公室']
  const routes = [a + style + destinations[0], b + style + destinations[1]]
  const lead = (split ? '请' : '请于4月7日17点前') + verb + a + join + b
  const deadlines = split ? pair.map(([name, date]) => name + date + '截止') : []
  const line = [lead, ...deadlines, ...(reverse ? routes.toReversed() : routes)].join('，')
  check('P68 材料与交件渠道', line + '。', r => {
    exactCount(r, split ? 2 : 1, 2)
    assert.ok(r.tasks.every(t => t.selected && t.inferenceLevel === 'explicit'))
    for (const [index, [name, , value]] of pair.entries()) {
      const file = r.materials.find(m => m.name === name)
      assert.ok(file?.selected && file.submissionChannel === destinations[index])
      assert.ok(r.evidence.some(e => file.evidenceIds.includes(e.id) && e.quote === routes[index]))
      if (split) handoff(r, verb + name, name, value)
    }
    if (!split) {
      const [task] = r.tasks
      const [time] = r.timePoints
      assert.equal(time.normalizedValue, pair[0][2])
      assert.ok(time.selected)
      assert.deepEqual(time.relatedTaskTempIds, [task.tempId])
      assert.deepEqual(task.timePointTempIds, [time.tempId])
      for (const file of r.materials) {
        assert.deepEqual(file.relatedTaskTempIds, [task.tempId])
        assert.ok(task.materialTempIds.includes(file.tempId) && time.relatedMaterialTempIds.includes(file.tempId))
      }
    }
  })
}

const revisions = [
  ['2027-01-01', '2027-01-10'], ['2026-04-30', '2026-05-10'],
  ['2026-12-31', '2027-01-15'], ['2028-02-28', '2028-03-16'],
]
const delays = [['顺延一天', 1], ['提前两天', -2], ['截止日期推迟3个自然日', 3], ['顺延一个工作日', null]]
const repeat = [
  ['采纳', '改到'], ['采纳', '改为'], ['采纳', '现调整至'],
  ['保留', '拟改为'], ['保留', '未改到'], ['保留', '能否改到'], ['矛盾', '提前至'],
]
for (const [[verb, name], [date, revision], [delay, days], [kind, word], [label, h]] of product(
  submissions, revisions, delays, repeat, [['', ''], ['9点', '09:00'], ['中午12点半', '12:30']],
)) {
  // A relative workday correction has no known new date to compare with for a direction conflict.
  if (kind === '矛盾' && days === null) continue
  const change = word + full(revision) + label + (word === '能否改到' ? '？' : '。')
  const line = '请于' + full(date) + '17点前' + verb + name + '，' + delay + '，' + change
  const prior = days === null ? null : move(date, days) + clock('17:00')
  const value = kind === '矛盾' ? null : kind === '保留' ? prior : revision + clock(h)
  check('P70 连续变更', line, r => revised(r, verb, name, value))
}

const written = ['研究计划', '课程心得', '项目总结', '读书笔记', '教学计划', '实践心得', '实习总结', '听课笔记']
for (const [verb, name, format] of product(verbs, written, ['', 'PDF', 'DOCX'])) {
  const request = verb + format + name
  const lines = [
    '请于2027年3月10日17点前' + request,
    '请' + request + '，' + name + '截止2027年3月10日17点',
    '请于2027年3月9日17点前' + request + '，顺延一天',
  ]
  for (const line of lines) {
    check('P73 书面交件', line + '。', r => {
      exactCount(r, 1)
      assert.ok(r.tasks[0].title.includes(name))
      const { file } = handoff(r, r.tasks[0].title, name, '2027-03-10T17:00:00+08:00')
      assert.ok(file.required && (!format || file.formatRequirements.includes(format)))
      assert.ok(r.evidence.every(e => line.includes(e.quote)))
    })
  }
}

const documents = ['研究计划', '课程心得', '成绩单', '报名表', '项目总结', '申请书']
for (const [verb, a, formats, [left, right], style, mode] of product(
  verbs, documents, [['PDF', 'DOCX'], ['DOC', 'PDF']], [['（', '）'], ['(', ')']], ['截止', '后置', '期限'], [0, 1, 2],
)) {
  const b = documents[(documents.indexOf(a) + mode) % documents.length]
  const names = mode ? [a, b] : [a]
  const lines = names.map((name, i) => dated(name + left + formats[i] + right, i ? '3月15日14点' : '3月10日17点', style))
  const source = ['请' + verb + names.join('和'), ...(mode === 2 ? lines.toReversed() : lines)].join('，')
  check('P74 括注、格式与日期', source + '。', r => {
    exactCount(r, names.length)
    for (const [i, name] of names.entries()) {
      const value = i ? '2026-03-15T14:00:00+08:00' : '2026-03-10T17:00:00+08:00'
      const { file, time } = handoff(r, verb + name, name, value)
      assert.ok(file.required && file.formatRequirements.includes(formats[i]))
      assert.ok(quoted(r, file, lines[i]) && quoted(r, time, lines[i]))
    }
  })
}

for (const [section, count] of sizes) {
  const failed = failures.filter(row => row.section === section)
  console.log(section, count - failed.length, '/', count)
  for (const sample of failed.slice(0, 3)) console.error(JSON.stringify(sample))
}
console.log('合成组合通过', total - failures.length, '/', total)
assert.deepEqual([...sizes.values()], [2304, 1584, 1600, 2880, 840, 1800, 2160, 1296, 288, 864])
assert.equal(total, 15616)
if (failures.length) process.exitCode = 1
