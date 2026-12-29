import { Component, Suspense, type ReactNode } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'

interface PageLoadBoundaryProps {
  children: ReactNode
  failure?: (retry: () => void) => ReactNode
  onRetry: () => void
}

interface PageLoadBoundaryState {
  failed: boolean
}

export class PageLoadBoundary extends Component<PageLoadBoundaryProps, PageLoadBoundaryState> {
  state: PageLoadBoundaryState = { failed: false }

  static getDerivedStateFromError(): PageLoadBoundaryState {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    if (this.props.failure) return this.props.failure(this.props.onRetry)

    return (
      <main className="page page-load-error" role="alert">
        <AlertTriangle size={28} aria-hidden="true" />
        <div>
          <span className="eyebrow">页面资源没有完整载入</span>
          <h1>这次打开没有成功</h1>
          <p>网络波动或刚刚发布新版本时，旧页面可能暂时找不到新的模块。你的本机数据不会因此丢失。</p>
          <button className="primary-button" type="button" onClick={this.props.onRetry}>
            <RefreshCw size={16} aria-hidden="true" />重新加载应用
          </button>
        </div>
      </main>
    )
  }
}

export function PanelLoadBoundary({ children, label, onClose }: {
  children: ReactNode
  label: string
  onClose: () => void
}) {
  return (
    <PageLoadBoundary onRetry={() => window.location.reload()} failure={retry => (
      <div className="app-toast" role="alert">
        <span>{label}未能载入，请检查网络后重新加载。</span>
        <button type="button" onClick={retry}>重新加载</button>
        <button type="button" onClick={onClose}>关闭</button>
      </div>
    )}>
      <Suspense fallback={<div className="workspace-status" role="status">正在打开{label}…</div>}>
        {children}
      </Suspense>
    </PageLoadBoundary>
  )
}
