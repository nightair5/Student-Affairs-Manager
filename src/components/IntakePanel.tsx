import {
  Camera,
  FileImage,
  FileText,
  Link2,
  LoaderCircle,
  PenLine,
  Sparkles,
  Upload,
  X,
} from 'lucide-react'
import {
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
} from 'react'
import {
  extractFileContent,
  type FileExtractionStatus,
} from '../lib/fileExtraction'
import { fetchAuthorizedLinkText } from '../lib/linkExtraction'
import { extractionNotice, type ExtractionDetails, type ExtractionState } from '../lib/extractionNotice'
import type { IntakeInput } from '../lib/intake'
import { useDialogFocusTrap } from '../lib/useDialogFocusTrap'
import { manualEntryIssue, manualEntryText } from '../recognition/manualEntry'
import type { ParsedSuggestion, Priority, SourceType, TaskCategory } from '../types'

interface IntakePanelProps {
  onClose: () => void
  onSubmitIntake: (input: IntakeInput, reviewOnly?: boolean) => Promise<void>
  smartExtractionStatus: ExtractionState
  extractionDetails?: ExtractionDetails | null
}

type IntakeFileStatus = FileExtractionStatus | 'idle' | 'reading'

export function IntakePanel({ onClose, onSubmitIntake, smartExtractionStatus, extractionDetails }: IntakePanelProps) {
  const [reviewOnly, setReviewOnly] = useState(false)
  const notice = extractionNotice(smartExtractionStatus, extractionDetails)
  const [sourceType, setSourceType] = useState<SourceType>('text')
  const [manualMode, setManualMode] = useState(false)
  const [content, setContent] = useState('')
  const [sourceTitle, setSourceTitle] = useState('')
  const [fileName, setFileName] = useState('')
  const [mimeType, setMimeType] = useState('')
  const [fileSize, setFileSize] = useState<number | undefined>()
  const [fileHash, setFileHash] = useState('')
  const [fileStatus, setFileStatus] = useState<IntakeFileStatus>('idle')
  const [fileMessage, setFileMessage] = useState('')
  const [fileProgress, setFileProgress] = useState(0)
  const [linkUrl, setLinkUrl] = useState('')
  const [linkAuthorized, setLinkAuthorized] = useState(false)
  const [linkStatus, setLinkStatus] = useState<'idle' | 'reading' | 'ready' | 'error'>('idle')
  const [linkMessage, setLinkMessage] = useState('')
  const [isDragging, setIsDragging] = useState(false)
  const [isParsing, setIsParsing] = useState(false)
  const [manualTitle, setManualTitle] = useState('')
  const [manualDeadline, setManualDeadline] = useState('')
  const [manualDuration, setManualDuration] = useState(30)
  const [manualNextAction, setManualNextAction] = useState('')
  const [manualCategory, setManualCategory] = useState<TaskCategory>('其他')
  const [manualPriority, setManualPriority] = useState<Priority>('中')
  const [manualMaterials, setManualMaterials] = useState('')
  const [submitError, setSubmitError] = useState('')
  const titleId = useId()
  const firstControlRef = useRef<HTMLTextAreaElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  useDialogFocusTrap(panelRef, onClose, firstControlRef)

  const selectSourceType = (nextType: SourceType) => {
    setSubmitError('')
    setManualMode(false)
    setSourceType(nextType)
    setContent('')
    setSourceTitle('')
    setFileName('')
    setMimeType('')
    setFileSize(undefined)
    setFileHash('')
    setFileStatus('idle')
    setFileMessage('')
    setFileProgress(0)
    setLinkUrl('')
    setLinkAuthorized(false)
    setLinkStatus('idle')
    setLinkMessage('')
  }

  const selectManualMode = () => {
    setManualMode(true)
    setSubmitError('')
    setSourceType('text')
    setContent('')
    setFileName('')
    setFileStatus('idle')
    setFileMessage('')
    setFileProgress(0)
  }

  const processFile = async (file: File) => {
    if (isParsing) return
    const isImage = file.type.startsWith('image/')
    setSourceType(isImage ? 'image' : 'file')
    setFileName(file.name)
    setMimeType(file.type)
    setFileSize(file.size)
    setSourceTitle(file.name)
    setContent('')
    setFileStatus('reading')
    setFileMessage('正在本机读取，不会上传文件……')
    setFileProgress(0)
    const result = await extractFileContent(file, {
      onProgress: ({ progress, message }) => {
        setFileProgress(Math.max(0, Math.min(100, Math.round(progress * 100))))
        setFileMessage(message)
      },
    })
    if (result.status !== 'error' && globalThis.crypto?.subtle) {
      try {
        const digest = await globalThis.crypto.subtle.digest('SHA-256', await file.arrayBuffer())
        setFileHash(Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(''))
      } catch {
        setFileHash('')
      }
    }
    setContent(result.text)
    setFileStatus(result.status)
    setFileMessage(result.message)
  }

  const handleFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (file) void processFile(file)
    event.target.value = ''
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setIsDragging(false)
    const file = event.dataTransfer.files[0]
    if (file) void processFile(file)
  }

  const handlePaste = (event: ClipboardEvent<HTMLElement>) => {
    const image = Array.from(event.clipboardData.files).find((file) => file.type.startsWith('image/'))
    if (!image) return
    event.preventDefault()
    void processFile(image)
  }

  const fileNeedsContent = !manualMode && (sourceType === 'file' || sourceType === 'image')
  const canSubmit = manualMode
    ? Boolean(manualTitle.trim() && manualDeadline && manualNextAction.trim() && manualDuration)
    :
    fileStatus !== 'reading' &&
    fileStatus !== 'error' &&
    fileStatus !== 'unsupported' &&
    Boolean(content.trim()) &&
    (sourceType !== 'link' || Boolean(linkUrl.trim())) &&
    (!fileNeedsContent || Boolean(fileName))

  const handleParse = async (event: FormEvent) => {
    event.preventDefault()
    if (!canSubmit || isParsing) return
    setSubmitError('')
    setIsParsing(true)
    try {
      if (manualMode) {
        const entry: ParsedSuggestion = {
          id: 'manual-' + crypto.randomUUID(),
          title: manualTitle.trim(),
          category: manualCategory,
          deadline: manualDeadline,
          estimatedMinutes: manualDuration,
          nextAction: manualNextAction.trim(),
          description: '由用户手动录入。',
          priority: manualPriority,
          materials: [...new Set(manualMaterials.split(/[，,、]/).map(value => value.trim()).filter(Boolean))],
          evidence: '',
          confidence: '高',
        }
        const issue = manualEntryIssue(entry, Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai')
        if (issue) {
          setSubmitError(issue)
          return
        }
        const evidence = manualEntryText(entry)
        await onSubmitIntake({
          sourceType: 'text',
          content: evidence,
          sourceTitle: '手动任务 · ' + entry.title,
          manualSuggestion: { ...entry, evidence },
        }, reviewOnly)
      } else {
        await onSubmitIntake({ sourceType, content, sourceTitle, fileName, mimeType, fileSize, fileHash, url: linkUrl }, reviewOnly)
      }
    } catch {
      setSubmitError(manualMode
        ? '手动任务暂未完成保存。请保留填写内容，检查本机存储后再试。'
        : '整理未完成，请保留原文并检查本机存储。')
    } finally {
      setIsParsing(false)
    }
  }

  const readLink = async () => {
    if (!linkAuthorized || !linkUrl.trim()) return
    setLinkStatus('reading')
    setLinkMessage('正在通过受控服务读取网页正文，不执行页面脚本……')
    try {
      const result = await fetchAuthorizedLinkText(linkUrl.trim())
      setLinkUrl(result.finalUrl)
      setSourceTitle((current) => current.trim() || result.title)
      setContent(result.text)
      setLinkStatus('ready')
      setLinkMessage(`已读取网页正文（${result.text.length.toLocaleString('zh-CN')} 字）。请核对后再整理。`)
    } catch (cause) {
      setLinkStatus('error')
      setLinkMessage(cause instanceof Error ? cause.message : '网页正文读取失败，请粘贴正文后继续。')
    }
  }

  return (
    <div className="modal-backdrop" role="presentation">
      <section ref={panelRef} className="intake-panel" role="dialog" aria-modal="true" aria-labelledby={titleId} onPaste={handlePaste}>
        <header className="intake-header">
          <div>
            <span className="eyebrow">录入新事项</span>
            <h2 id={titleId}>把通知原样放进来</h2>
            <p>明确的待办和活动直接加入，时间不清楚的留在草稿里。</p>
          </div>
          <button className="icon-button" type="button" onClick={onClose} disabled={isParsing} aria-label="关闭录入面板">
            <X size={20} />
          </button>
        </header>
        <form className="intake-body" onSubmit={handleParse}>
          <fieldset className="intake-fields" disabled={isParsing}>
          <div className="source-tabs" role="tablist" aria-label="选择来源">
            <button type="button" className={!manualMode && sourceType === 'text' ? 'active' : ''} onClick={() => selectSourceType('text')}>
              <FileText size={17} />粘贴消息
            </button>
            <button type="button" className={!manualMode && (sourceType === 'file' || sourceType === 'image') ? 'active' : ''} onClick={() => selectSourceType('file')}>
              <FileImage size={17} />上传文件
            </button>
            <button type="button" className={!manualMode && sourceType === 'link' ? 'active' : ''} onClick={() => selectSourceType('link')}>
              <Link2 size={17} />网页链接
            </button>
            <button type="button" className={manualMode ? 'active' : ''} onClick={selectManualMode}>
              <PenLine size={17} />手动建任务
            </button>
          </div>
          {!manualMode && sourceType === 'text' && (
            <label className="field">
              <span>粘贴老师消息、群通知或网页正文</span>
              <textarea ref={firstControlRef} value={content} onChange={(event) => setContent(event.target.value)} rows={7} placeholder="例如：8 月 4 日 18:00 前提交报名表；8 月 6 日上午 9 点参加说明会……" required />
              <small>包含多个时间也没关系，系统会逐条拆开。</small>
              {!content && <button className="example-fill" type="button" onClick={() => setContent('比赛通知：8月4日18:00提交报名表和确认函；8月6日上午9点参加说明会；8月8日20:00上传作品初稿。')}>不会填？放入一段示例</button>}
            </label>
          )}
          {!manualMode && (sourceType === 'file' || sourceType === 'image') && (
            <>
              <div
                className={`upload-zone ${isDragging ? 'dragging' : ''}`}
                onDragEnter={(event) => { event.preventDefault(); setIsDragging(true) }}
                onDragOver={(event) => event.preventDefault()}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node)) setIsDragging(false)
                }}
                onDrop={handleDrop}
              >
                {fileStatus === 'reading' ? <LoaderCircle className="spin" size={30} /> : <Upload size={30} strokeWidth={1.5} />}
                <strong>{fileName || '拖入文件，或从设备中选择'}</strong>
                <p>支持 20 MB 内的 TXT、Markdown、带文本层 PDF 和图片；也可直接粘贴截图。只保存提取文字与文件指纹，不保存文件本体。</p>
                <div className="upload-actions">
                  <label className="secondary-button file-picker">选择文件
                    <input type="file" accept=".txt,.md,.markdown,.pdf,image/*" onChange={handleFile} />
                  </label>
                  <label className="secondary-button file-picker mobile-capture"><Camera size={16} />拍摄截图
                    <input type="file" accept="image/*" capture="environment" onChange={handleFile} />
                  </label>
                </div>
                {fileMessage && (
                  <div className={`extraction-state ${fileStatus}`} role={fileStatus === 'error' || fileStatus === 'unsupported' ? 'alert' : 'status'}>
                    <p>{fileMessage}</p>
                    {fileStatus === 'reading' && fileProgress > 0 && (
                      <progress value={fileProgress} max="100" aria-label="本地文字识别进度">{fileProgress}%</progress>
                    )}
                  </div>
                )}
              </div>
              {fileName && (
                <label className="field manual-source-field">
                  <span>{fileStatus === 'ready' ? '已提取原文（可核对修改）' : '人工补充原文（必填）'}</span>
                  <textarea value={content} onChange={(event) => setContent(event.target.value)} rows={8} placeholder="请粘贴或输入通知中的日期、事项、材料等原文……" required />
                  <small>图片和扫描 PDF 在本机识别，文件本体不会上传。请先核对提取出的文字。</small>
                </label>
              )}
            </>
          )}
          {!manualMode && sourceType === 'link' && (
            <>
              <label className="field"><span>网页标题</span><input type="text" value={sourceTitle} onChange={(event) => setSourceTitle(event.target.value)} placeholder="例如：学院 2026 推免预通知" required /></label>
              <label className="field"><span>网页链接</span><input type="url" value={linkUrl} onChange={(event) => { setLinkUrl(event.target.value); if (!notice.limited) setContent(''); setLinkStatus('idle'); setLinkMessage('') }} placeholder="https://..." required />
                <small>{notice.limited ? '本站不自动读取网页。链接只留在本机，请将需要整理的正文粘贴到下方。' : '可逐次授权读取公开的 HTTPS 网页，或直接粘贴正文。'}</small>
              </label>
              {!notice.limited && <>
                <label className="link-authorization">
                  <input type="checkbox" checked={linkAuthorized} onChange={(event) => setLinkAuthorized(event.target.checked)} />
                  <span>我确认有权读取这个公开网页，并同意把读取到的正文用于本次任务整理。</span>
                </label>
                <button className="secondary-button wide" type="button" onClick={() => void readLink()} disabled={!linkAuthorized || !linkUrl.trim() || linkStatus === 'reading'}>
                  {linkStatus === 'reading' ? <LoaderCircle className="spin" size={17} /> : <Link2 size={17} />}
                  {linkStatus === 'reading' ? '正在读取网页…' : '授权读取网页正文'}
                </button>
              </>}
              {linkMessage && <p className={`extraction-state ${linkStatus}`} role={linkStatus === 'error' ? 'alert' : 'status'}>{linkMessage}</p>}
              <label className="field"><span>网页正文（可核对修改）</span><textarea value={content} onChange={(event) => setContent(event.target.value)} rows={8} placeholder="请粘贴网页正文……" required /><small>可以先修改正文，再点整理。</small></label>
            </>
          )}
          {manualMode && (
            <fieldset className="manual-task-form" onChange={() => setSubmitError('')}>
              <legend>手动填写一项任务</legend>
              {submitError && <p className="extraction-state error" role="alert">{submitError}</p>}
              <div className="form-grid">
                <label className="field span-2"><span>任务名称</span><input value={manualTitle} onChange={(event) => setManualTitle(event.target.value)} required /></label>
                <label className="field"><span>分类</span><select value={manualCategory} onChange={(event) => setManualCategory(event.target.value as TaskCategory)}>{(['比赛', '保研', '课程', '老师任务', '其他'] as TaskCategory[]).map((category) => <option key={category}>{category}</option>)}</select></label>
                <label className="field"><span>截止时间</span><input type="datetime-local" value={manualDeadline} onChange={(event) => setManualDeadline(event.target.value)} required /></label>
                <label className="field"><span>预计耗时（分钟）</span><input type="number" min="5" max="10080" step="1" value={manualDuration || ''} onChange={(event) => setManualDuration(Number(event.target.value))} required /></label>
                <label className="field"><span>优先级</span><select value={manualPriority} onChange={(event) => setManualPriority(event.target.value as Priority)}>{(['高', '中', '低'] as Priority[]).map((priority) => <option key={priority}>{priority}</option>)}</select></label>
                <label className="field span-2"><span>下一步动作</span><input value={manualNextAction} onChange={(event) => setManualNextAction(event.target.value)} placeholder="例如：先下载报名表模板" required /></label>
                <label className="field span-2"><span>材料（可选，用逗号分隔）</span><input value={manualMaterials} onChange={(event) => setManualMaterials(event.target.value)} /></label>
              </div>
            </fieldset>
          )}
          {!manualMode && submitError && <p className="extraction-state error" role="alert">{submitError}</p>}
          <div className={`privacy-note ${smartExtractionStatus === 'connected' ? 'cloud-enabled' : 'cloud-unavailable'}`}><Sparkles size={18} /><p>
            <strong>{manualMode ? '本机手动录入' : notice.label}</strong>{' '}
            {manualMode
              ? ' 手填内容只保存在本机。'
              : sourceType === 'link' && !content.trim()
                ? '只有链接时不会调用云端识别，请先粘贴正文。'
                : notice.send}
            {!manualMode && notice.limits && <span className="extraction-limits">{notice.limits}</span>}
          </p></div>
          <label className="review-first"><input type="checkbox" disabled={isParsing} checked={reviewOnly} onChange={e => setReviewOnly(e.target.checked)} />先核对，只保存草稿</label>
          </fieldset>
          <button className="primary-button wide" type="submit" disabled={!canSubmit || isParsing}>
            {isParsing ? <><LoaderCircle className="spin" size={18} />{manualMode ? '正在保存…' : '正在智能整理…'}</>
              : reviewOnly ? '整理成草稿' : manualMode ? <><PenLine size={18} />保存到日程</> : <><Sparkles size={18} />一键整理并加入日程</>}
          </button>
        </form>
      </section>
    </div>
  )
}
