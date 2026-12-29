// npx --no-install vite-node scripts/replay-form-requirements.mjs
// Anonymous generated examples only. No workspace, dataset or cloud provider.
import assert from 'node:assert/strict'
import { product, quoted, replay } from './notice-replay-utils.mjs'

const { check, report } = replay()
const forms = ['报名表', '申请表', '推荐表', '登记表', '调查问卷']
const documents = ['报名表', '成绩单', '登记表', '申请书', '调研报告', '实习总结']
const writing = ['填好', '填写', '填报']
const submitting = ['提交', '递交', '上交', '交']
const fill = word => word === '填报' ? '填报' : '填写'
const day = '2026-04-07'
const morning = day + 'T09:00:00+08:00'
const evening = day + 'T17:00:00+08:00'
const printDate = '2026-04-09T17:00:00+08:00'
const due = '2026-04-12T10:00:00+08:00'
const review = r => assert.ok(r.ambiguities.some(a => a.field === '提交要求'))
const selected = rows => rows.filter(row => row.selected)
const ids = rows => rows.map(row => row.tempId)

function sizes(r, tasks, files = tasks, dates = tasks) {
  assert.equal(r.events.length, 0)
  for (const [rows, count] of [[r.tasks, tasks], [r.materials, files], [r.timePoints, dates]]) {
    assert.equal(rows.length, count)
    assert.equal(new Set(ids(rows)).size, count)
  }
}

function selection(r, count) {
  assert.equal(r.events.length, 0)
  for (const group of [r.tasks, r.materials, r.timePoints]) assert.equal(selected(group).length, count)
}

// A milestone may group tasks in a different order. Check relationships
// in both directions so an unrelated file/date cannot satisfy the case.
function linked(r, index, name, date, extra = []) {
  const task = r.tasks.find(t => t.tempId === 'task-' + index)
  assert.ok(task?.selected, '未找到选中的第 ' + index + ' 项任务')
  const files = r.materials.filter(m => m.relatedTaskTempIds.includes(task.tempId))
  assert.deepEqual(files.map(m => m.name), [name, ...extra])
  assert.deepEqual(task.materialTempIds, ids(files))
  for (const file of files) {
    assert.ok(file.selected)
    assert.deepEqual(file.relatedTaskTempIds, [task.tempId])
  }
  const times = r.timePoints.filter(p => p.relatedTaskTempIds.includes(task.tempId))
  assert.deepEqual(task.timePointTempIds, ids(times))
  assert.equal(times.length, date ? 1 : 0)
  const [time] = times
  if (date) {
    assert.ok(time.selected)
    assert.equal(time.normalizedValue, date)
    assert.deepEqual(time.relatedTaskTempIds, [task.tempId])
    assert.deepEqual(time.relatedMaterialTempIds, ids(files))
  }
  return { task, time, file: files[0] }
}

function step(r, index, verb, name, date, channel = null, extra = []) {
  const { task, time, file } = linked(r, index, name, date, extra)
  assert.equal(task.title, verb + name)
  assert.equal(task.actionObject, name)
  assert.equal(task.actionVerb, verb)
  assert.deepEqual(task.dependencyTempIds, index === 1 ? [] : ['task-' + (index - 1)])
  assert.equal(time.type, index === 1 || verb === '打印' ? 'task_deadline' : 'submission_deadline')
  assert.equal(file.submissionChannel, channel)
  return file
}

function pairs(section, names, words, verbs, joins, clock) {
  const dates = [
    ['4月7日', '4月20日', day, '2026-04-20'],
    ['4月7日9点', clock, morning, evening],
    ['4月7日9点', '4月20日17点', morning, '2026-04-20T17:00:00+08:00'],
  ]
  const modes = [['请', false], ['请', true], ['无需', false], ['班长负责', false]]
  for (const [name, word, verb, join, [a, b, first, last], [prefix, left]] of product(names, words, verbs, joins, dates, modes)) {
    const source = prefix + '于' + a + '前' + word + (left ? name : '') + join + b + '前' + verb + (left ? '' : name) + '。'
    check(section, source, r => {
      if (prefix !== '请') return selection(r, 0)
      sizes(r, 2)
      assert.deepEqual(ids(r.tasks), ['task-1', 'task-2'])
      step(r, 1, fill(word), name, first)
      step(r, 2, verb, name, last)
    })
  }
}

pairs('P82 表名位置', [...forms, '信息表'], ['填写'], ['提交', '上传'], ['，', '并于', '，并于', '并', '，在', '，再于'], '4月7日17点')

const media = [['纸质版', '电子版'], ['电子版', '纸质版']]
for (const [name, verb, [a, b], join, mode] of product(
  documents, submitting, media, ['和', '或', '、', '及', '与', '以及', '或者'], [0, 1, 2, 3, 4, 5],
)) {
  const phrase = a + join + b + (mode === 4 && !join.includes('或') ? '各一份' : '')
  const object = [phrase + name, phrase + '的' + name, name + '的' + phrase, name + '（' + phrase + '）',
    name + '，' + phrase, name + phrase][mode]
  const source = mode === 5 ? '请' + verb + object + '，' + name + '4月7日17点前。' : '请于4月7日17点前' + verb + object + '。'
  check('P83 纸质版与电子版', source, r => {
    sizes(r, 1)
    const { file } = linked(r, 1, name, evening)
    assert.ok(file.required && quoted(r, file, phrase))
    assert.equal(file.formatRequirements.join(' '), phrase)
    assert.equal(file.quantity, null)
  })
}

let reordered = 0
for (const [name, verb, [to, at], reverse, separator, mode] of product(
  documents, ['提交', '上交', '递交'], [['教务处', '教学平台'], ['学院办公室', '学校系统']],
  [false, true], ['，', ','], ['无期限', '共同', '分开', '仅电子', '任选'],
)) {
  const request = '请' + (mode === '共同' ? '于4月7日17点前' : '') + verb + name
  const datedUpload = !['无期限', '共同'].includes(mode)
  const paper = '纸质版' + (mode === '分开' ? '于4月7日17点前' : '') + '交到' + to
  const digital = '电子版' + (datedUpload ? '于4月9日18点前' : '') + '上传至' + at
  const source = [request, ...(reverse ? [digital, paper] : [paper, digital])].join(separator) + (mode === '任选' ? '，二选一' : '') + '。'
  check('P84 分渠道交件', source, r => {
    if (mode === '任选') {
      sizes(r, 1, 1, 0)
      assert.ok(r.tasks[0].title.includes(name))
      assert.equal(r.materials[0].submissionChannel, null)
      return review(r)
    }
    const a = mode === '共同' || mode === '分开' ? evening : null
    const b = datedUpload ? '2026-04-09T18:00:00+08:00' : mode === '共同' ? evening : null
    sizes(r, 2, 2, Number(!!a) + Number(!!b))
    if (r.tasks[0].tempId !== 'task-1') reordered++
    for (const [index, format, action, date, place, line, other] of [
      [reverse ? 2 : 1, '纸质版', '提交', a, to, paper, digital],
      [reverse ? 1 : 2, '电子版', '上传', b, at, digital, paper],
    ]) {
      const { task, file } = linked(r, index, name, date)
      assert.equal(task.title, action + name + '（' + format + '）')
      assert.deepEqual(file.formatRequirements, [format])
      assert.equal(file.submissionChannel, place)
      const quotes = r.evidence.filter(e => file.evidenceIds.includes(e.id)).map(e => e.quote)
      assert.ok(quotes.includes(request) && quotes.includes(line) && !quotes.includes(other))
    }
  })
}
console.log('P84 两项交件按阶段分组后与原文次序不同的组合数', reordered)

pairs('P85 同日时刻与不同动词', ['申请表', '报名表'], [...writing, '填写好'], [...submitting, '上传', '报送'],
  ['，', '并于', '，并于', '并'], '17点')

const fields = [
  ['命名为姓名加学号', { naming: '姓名加学号' }],
  ['格式为PDF', { format: 'PDF' }],
  ['文件格式为PDF，文件名为学号', { format: 'PDF', naming: '学号' }],
  ['另附成绩单', { attachment: '成绩单' }],
  ['须附成绩单', { attachment: '成绩单' }],
  ['随表附授权书', { attachment: '授权书' }],
  ['一式两份', { copies: 2 }],
  ['命名为学号，另附成绩单', { naming: '学号', attachment: '成绩单' }],
  ['格式为PDF。以上由班长负责', null],
  ['命名为姓名。以上均取消', null],
  ['另附成绩单。以上无需学生操作', null],
]
for (const [name, verb, word, join, [tail, expected]] of product(
  forms, ['提交', '递交', '上交', '上传'], writing, ['，', '并于', '，并于'], fields,
)) {
  const source = '请于4月7日前' + word + join + '4月9日17点前' + verb + name + '，' + tail + '。'
  check('P86 格式、命名及附件', source, r => {
    if (!expected) {
      selection(r, 0)
      return review(r)
    }
    const extra = expected.attachment ? [expected.attachment] : []
    sizes(r, 2, 2 + extra.length)
    const first = step(r, 1, fill(word), name, day)
    const second = step(r, 2, verb, name, printDate, null, extra)
    assert.deepEqual([first.formatRequirements, first.namingRequirements, first.quantity], [[], [], null])
    assert.equal(second.formatRequirements.join(''), expected.format ?? '')
    assert.equal(second.namingRequirements.join(''), expected.naming ?? '')
    assert.equal(second.quantity, expected.copies ?? null)
  })
}

for (const [name, verb, word, prefix, place, tail] of product(
  forms, submitting, writing, ['必须', '请', '应当', ''], ['教务处', '南楼 201'], ['', '。以上由班长负责', '免交', '。以上时间暂定'],
)) {
  const end = tail === '免交' ? '，' + name + '无需提交' : tail
  const source = '请于4月7日前' + word + name + '，4月9日17点前打印，4月12日10点前' + prefix + verb + '到' + place + end + '。'
  check('P87 打印和交件', source, r => {
    if (tail) {
      selection(r, tail === '免交' ? 2 : 0)
      review(r)
      if (tail !== '免交') return
    } else {
      sizes(r, 3)
      step(r, 3, verb, name, due, place)
    }
    step(r, 1, fill(word), name, day)
    step(r, 2, '打印', name, printDate)
  })
}

// Combine newer changes with preceding steps. Check that the calendar
// contains only the new deadline, and that the old one is still cited.
for (const [name, verb, print, place, tail] of product(
  forms, submitting, [false, true], ['教务处', '南楼 201'],
  ['改为4月30日', '交件时间调整为4月30日', '改为4月30日前交到学院办公室',
    '须附成绩单。以上均取消', '格式为PDF。以上由班长负责', '命名为学号，另附成绩单。上述均已取消'],
)) {
  const head = '请于4月7日前填写' + name + (print ? '，4月9日17点前打印' : '')
  const source = head + '，4月12日10点前' + verb + '到' + place + '，' + tail + '。'
  check('P87 后续变更', source, r => {
    if (tail.includes('。')) {
      selection(r, 0)
      return review(r)
    }
    const count = print ? 3 : 2
    sizes(r, count)
    step(r, 1, '填写', name, day)
    if (print) step(r, 2, '打印', name, printDate)
    step(r, count, verb, name, '2026-04-30', tail.includes('办公室') ? '学院办公室' : place)
    assert.ok(r.ambiguities.some(a => a.field === '原截止时间' && a.message.includes('4月12日')))
  })
}

report([864, 2016, 720, 2304, 1980, 1920, 480], 10284)
