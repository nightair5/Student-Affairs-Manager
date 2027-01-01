import { describe, expect, it } from 'vitest'
import {
  RECOGNITION_MODEL_NAME,
  RECOGNITION_PROMPT_VERSION,
  RECOGNITION_SCHEMA_VERSION,
  recognitionPromptModules,
  recognitionSystemPrompt,
} from './prompt'

describe('Recognition 2.8 modular prompt contract', () => {
  it('keeps schema and model fixed while advancing only the prompt version', () => {
    expect(RECOGNITION_SCHEMA_VERSION).toBe('2.0')
    expect(RECOGNITION_MODEL_NAME).toBe('deepseek-v4-flash')
    expect(RECOGNITION_PROMPT_VERSION).toBe('recognition-2.8.2')
  })

  it('composes eight unique, auditable prompt modules', () => {
    expect(recognitionPromptModules).toHaveLength(8)
    expect(new Set(recognitionPromptModules.map((module) => module.id)).size).toBe(8)
    expect(recognitionSystemPrompt).toContain('DATA ONLY')
    expect(recognitionSystemPrompt).toContain('每个有业务含义的时间表达都必须成为顶层 timePoints')
    expect(recognitionSystemPrompt).toContain('材料不是任务')
    expect(recognitionSystemPrompt).toContain('先在内部完成事实清单，再做结构规划')
    expect(recognitionSystemPrompt).toContain('活动开始和结束不能当成个人任务的截止')
    expect(recognitionSystemPrompt).toContain('检查剩下的文字里是否仍有明确义务')
    expect(recognitionSystemPrompt).toContain('表内勾选、填报或确认要保留所操作的表单')
    expect(recognitionSystemPrompt).toContain('被动表达的义务/动作及对象')
    expect(recognitionSystemPrompt).toMatch(/Subtask.*最多一层/u)
    expect(recognitionSystemPrompt).toContain('不得使用 1970-01-01')
    expect(recognitionSystemPrompt).toContain('所有引用必须指向结果中真实存在且类型正确的 ID')
    expect(recognitionSystemPrompt).toContain('逐字存在的片段')
    expect(recognitionSystemPrompt).toContain('禁止用顶层 tasks 替代 standaloneTasks')
    expect(recognitionSystemPrompt).toContain('Ambiguity={id,field,message,options,evidenceIds}')
    expect(recognitionSystemPrompt).toContain('禁止“阶段 1”“阶段 2”占位')
    expect(recognitionSystemPrompt).toContain('一次提交动作可以关联多个 Material')
    expect(recognitionSystemPrompt).toContain('先找出约束整个分句的谓词')
    expect(recognitionSystemPrompt).toContain('旧时间与新时间')
  })

  it('preserves independent duties, dates and applicability in the deployed prompt', () => {
    expect(recognitionSystemPrompt).toContain('按能否分别完成区分动作')
    expect(recognitionSystemPrompt).toContain('每个未决事实单独占一项 ambiguity')
    expect(recognitionSystemPrompt).toContain('纯日期用 YYYY-MM-DD')
    expect(recognitionSystemPrompt).toContain('不能合写为一个问题')
    expect(recognitionSystemPrompt).toContain('旧新两个时间 ID')
    expect(recognitionSystemPrompt).toContain('不能仅因没有提及')
  })

  it('embeds a valid two-stage JSON outline without treating events as tasks', () => {
    const example = recognitionSystemPrompt.match(/禁止照抄示意内容）：(.+?)。优先使用扁平列表/u)?.[1]
    expect(example).toBeTruthy()
    expect(JSON.parse(example!)).toMatchObject({
      milestones: [{ tasks: [{ tempId: 'task-a' }], workPackages: [] }, { tasks: [], workPackages: [] }],
      standaloneTasks: [],
    })
    expect(recognitionSystemPrompt).toContain('只给动作建立相对截止')
  })

  it('distinguishes eligibility, participation, attendance and independent duties', () => {
    expect(recognitionSystemPrompt).toContain('资格或日期待核不等于项目归属冲突')
    expect(recognitionSystemPrompt).toContain('仅出席不建 Task')
    expect(recognitionSystemPrompt).toContain('不能因为不知道用户资格而漏掉')
    expect(recognitionSystemPrompt).toContain('所需材料清单不代表另有提交要求')
    expect(recognitionSystemPrompt).toContain('仅知道开始时间时不能推算结束后期限')
  })

  it('checks every clause and distinguishes scheduled attendance from informational notices', () => {
    expect(recognitionSystemPrompt).toContain('已有一项不等于全段已覆盖')
    expect(recognitionSystemPrompt).toContain('纯出席除外')
    expect(recognitionSystemPrompt).toContain('不归为 information_only')
    expect(recognitionSystemPrompt).toContain('自愿或推断项均写 selected=false')
    expect(recognitionSystemPrompt).toContain('仅一次交多份并列附件仍只建一项')
    expect(recognitionSystemPrompt).toContain('不能把活动 ID 当成任务前置')
    expect(recognitionSystemPrompt).toContain('连续的同日时刻分别引用日期和时分')
  })

  it('requires honest ambiguity instead of false time precision', () => {
    expect(recognitionSystemPrompt).toMatch(/relative\/vague.*normalizedValue=null.*needsConfirmation=true/u)
    expect(recognitionSystemPrompt).toContain('不得制造伪精确时间')
    expect(recognitionSystemPrompt).toContain('不能把下午三点写成 03:00')
  })
})
