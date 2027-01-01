import { ArrowLeft, ArrowRight, Check, ClipboardPaste, ListChecks, ShieldCheck, Sparkles, X } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { useDialogFocusTrap } from '../lib/useDialogFocusTrap'
import { isPublicSite } from '../lib/siteStorage'

interface OnboardingGuideProps {
  onClose: () => void
}

const steps = [
  {
    eyebrow: '第 1 步 · 收到通知',
    title: '直接粘贴，不用先整理',
    description: '把老师消息、群通知或网页正文原样粘进首页。文件、PDF 和截图则点“文件、图片或链接”。不用自己先找日期，也不用先想分类。',
    icon: ClipboardPaste,
    points: ['图片与扫描 PDF 在本机识别，先核对文字再整理', '网页通知可直接粘贴正文，只有链接无法拆分任务', '点“一键整理并加入日程”，明确的待办和活动自动加入'],
  },
  {
    eyebrow: '第 2 步 · 查看安排',
    title: '按时间看结果，想改再改',
    description: '截止时间和活动按日期排好。点待办可以改时间，点活动可以在日历查看。只想先看看时，整理前勾选“先核对”。',
    icon: ListChecks,
    points: ['没写日期的待办不会被随意分配时刻', '未改动的整批安排可以撤销，原文保留', '拿不准的部分留在“待确认”，不影响其他安排'],
  },
  {
    eyebrow: '第 3 步 · 每天执行',
    title: '打开首页，只看前三件',
    description: '日程和任务保存在当前浏览器。先按“下一步”行动，完成一件就勾掉一件；其余任务留在任务中心，不必一次管理全部。',
    icon: Sparkles,
    points: ['首页最多突出三项当前行动', '颜色只在紧急、逾期或缺材料时变暖', '点击任务可修改时间、耗时、提醒和材料'],
  },
  {
    eyebrow: '长期使用 · 记住三件事',
    title: '资料归你，决定也归你',
    description: isPublicSite
      ? '新版会在当前浏览器中单独保存，不会读取或覆盖旧试用版资料。换设备不会自动同步，请定期从项目档案导出 JSON 备份。'
      : '内容保存在当前浏览器中，换设备不会自动同步。请定期从项目档案导出 JSON 备份。',
    icon: ShieldCheck,
    points: ['每天：看今日 → 做下一步 → 标记完成', '每周：核对待确认、日历并生成周报', '每月：生成月报并导出一次 JSON 备份'],
  },
]

export function OnboardingGuide({ onClose }: OnboardingGuideProps) {
  const [step, setStep] = useState(0)
  const titleId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const current = steps[step]
  const Icon = current.icon

  useDialogFocusTrap(dialogRef, onClose, closeRef)

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 })
  }, [step])

  return <div className="modal-backdrop guide-backdrop" role="presentation">
    <section ref={dialogRef} className="onboarding-guide" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <header className="guide-header">
        <div className="guide-brand"><span><Sparkles size={18} /></span><strong>3 分钟上手事务管家</strong></div>
        <button ref={closeRef} className="icon-button" type="button" onClick={onClose} aria-label="关闭新手教程"><X size={19} /></button>
      </header>
      <div className="guide-progress" aria-label={`教程进度：第 ${step + 1} 步，共 ${steps.length} 步`}>
        {steps.map((item, index) => <span key={item.title} className={index <= step ? 'active' : ''} />)}
      </div>
      <div ref={contentRef} className="guide-content" aria-live="polite">
        <div className="guide-illustration" aria-hidden="true"><span>{step + 1}</span><Icon size={42} strokeWidth={1.4} /></div>
        <div>
          <span className="eyebrow">{current.eyebrow}</span>
          <h2 id={titleId}>{current.title}</h2>
          <p>{current.description}</p>
          <ul>{current.points.map((point) => <li key={point}><Check size={15} />{point}</li>)}</ul>
        </div>
      </div>
      <footer className="guide-footer">
        <button className="text-button" type="button" onClick={onClose}>跳过，以后从侧边栏重看</button>
        <div>
          {step > 0 && <button className="secondary-button" type="button" onClick={() => setStep((value) => value - 1)}><ArrowLeft size={16} />上一步</button>}
          {step < steps.length - 1
            ? <button className="primary-button" type="button" onClick={() => setStep((value) => value + 1)}>下一步<ArrowRight size={16} /></button>
            : <button className="primary-button" type="button" onClick={onClose}>开始使用<Check size={16} /></button>}
        </div>
      </footer>
    </section>
  </div>
}
