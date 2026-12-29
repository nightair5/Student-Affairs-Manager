import { Download, RotateCcw, Upload } from 'lucide-react'
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { createPortal } from 'react-dom'
import { useDialogFocusTrap } from '../lib/useDialogFocusTrap'
import { createClearConfirmation, type PendingClear } from '../lib/workspaceClear'
import { createWorkspaceImport, type PendingImport } from '../lib/workspaceImport'

interface WorkspaceControlsProps {
  counts: { projects: number; tasks: number; events: number }
  onExport: () => Promise<string>
  onImport: (serialized: string) => Promise<void>
  onClear: () => Promise<void>
}

interface WorkspaceConfirmationProps {
  counts: WorkspaceControlsProps['counts']
  selection: PendingImport | PendingClear
  onCancel: () => void
  onConfirm: () => void
}

export function WorkspaceConfirmation({ counts, selection, onCancel, onConfirm }: WorkspaceConfirmationProps) {
  const clearing = !selection.file
  const panel = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const progress = useRef<HTMLParagraphElement>(null)
  useDialogFocusTrap(panel, onCancel, cancel)
  useEffect(() => {
    if (selection.busy) progress.current?.focus()
  }, [selection.busy])
  return <div className="modal-backdrop knowledge-dialog-backdrop" role="presentation">
    <section ref={panel} className="knowledge-dialog" style={{ margin: 'auto', maxHeight: '100%', overflow: 'auto', overflowWrap: 'anywhere' }}
      role="dialog" aria-modal="true" aria-labelledby="import-title" aria-describedby="import-description import-warning">
      <span className="eyebrow">{clearing ? '清空数据' : '导入 JSON 备份'}</span>
      <h2 id="import-title">{clearing ? '清空本机工作区？' : '替换本机工作区？'}</h2>
      <p id="import-description">{selection.file ? <>将用 <strong><bdi>{selection.file.name}</bdi></strong> 的内容替换</> : '将清空'}当前浏览器在本站保存的{' '}
        {counts.projects} 个项目、{counts.tasks} 项任务、{counts.events} 个活动，以及来源、草稿、材料、提醒、历史和设置。</p>
      <p id="import-warning">{clearing ? '清空后无法撤销。已有的迁移备份仍然保留。' : '导入不会合并数据，替换后无法撤销。'}
        取消后可继续使用当前工作区，也可先导出 JSON 备份。</p>
      {selection.busy
        ? <p ref={progress} role="status" tabIndex={0}>{clearing ? '正在清空' : '正在校验并导入'}，请勿关闭页面。</p>
        : <div className="panel-actions">
          <button ref={cancel} type="button" className="secondary-button" onClick={onCancel}>取消</button>
          <button type="button" className="danger-button armed" onClick={onConfirm}>{clearing ? '确认清空' : '确认替换并导入'}</button>
        </div>}
    </section>
  </div>
}

export function WorkspaceControls({ counts, onExport, onImport, onClear }: WorkspaceControlsProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [pendingClear, setPendingClear] = useState<PendingClear | null>(null)
  const [message, setMessage] = useState('')
  const [selection, setSelection] = useState<PendingImport | null>(null)
  const [clearer] = useState(() => createClearConfirmation(setPendingClear, setMessage))
  const [importer] = useState(() => createWorkspaceImport(setSelection, setMessage))

  const exportData = async () => {
    try {
      const serialized = await onExport()
      const blob = new Blob([serialized], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `student-affairs-v8-backup-${new Date().toISOString().slice(0, 10)}.json`
      link.click()
      URL.revokeObjectURL(url)
      setMessage('已下载 Workspace v8 本机数据备份。')
    } catch {
      setMessage('导出失败：当前权威工作区尚未就绪。')
    }
  }

  const chooseBackup = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    trigger.current?.focus()
    importer.select(file)
  }

  return <section className="workspace-controls" aria-labelledby="workspace-controls-title">
    <div><span className="eyebrow">本机数据</span><h2 id="workspace-controls-title">备份与清空</h2><p>数据保存在当前设备、浏览器和站点中，不含文件本体，不支持跨设备同步。</p></div>
    <div className="workspace-control-actions">
      <button className="secondary-button" type="button" onClick={exportData}><Download size={16} />导出 JSON</button>
      <button ref={trigger} className="secondary-button" type="button" aria-haspopup="dialog"
        onClick={() => inputRef.current?.click()}><Upload size={16} />导入 JSON</button>
      <input ref={inputRef} className="sr-only" tabIndex={-1} aria-label="选择 JSON 备份" type="file" accept="application/json,.json" onChange={chooseBackup} />
      <button className="danger-button" type="button" aria-haspopup="dialog" onClick={clearer.open}><RotateCcw size={16} />清空数据</button>
    </div>
    {message && <p className="workspace-control-message" role="status">{message}</p>}
    {pendingClear && createPortal(<WorkspaceConfirmation counts={counts} selection={pendingClear} onCancel={clearer.cancel}
      onConfirm={() => void clearer.confirm(pendingClear, onClear)} />, document.body)}
    {selection && createPortal(<WorkspaceConfirmation counts={counts} selection={selection} onCancel={importer.cancel}
      onConfirm={() => void importer.confirm(selection, onImport)} />, document.body)}
  </section>
}
