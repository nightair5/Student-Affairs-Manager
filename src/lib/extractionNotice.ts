import type { ExtractionStatus } from './deepseekExtraction'
import { isPublicSite } from './siteStorage'

export type ExtractionState = 'checking' | 'connected' | 'unavailable'
export type ExtractionDetails = ExtractionStatus & { verified?: boolean }

export function extractionNotice(state: ExtractionState, service?: ExtractionDetails | null) {
  const limited = isPublicSite || service?.extractionOnly === true
  const online = state === 'connected'
  const label = state === 'checking'
    ? '正在检查智能服务'
    : !online ? 'DeepSeek 未连接 · 本地规则可用'
      : service?.verified ? 'DeepSeek V4 Flash 已连接' : 'DeepSeek 已配置 · 待首次识别'
  const send = online
    ? '点击后会向 DeepSeek 发送本次标题、正文（前 24,000 字）、来源类型、时间和时区。文件和已有任务、项目不会发送。'
    : `${service?.message ?? ''}本次只在本机整理，不会上传通知正文。`
  const remaining = service?.remaining === undefined ? '' : `今日剩余最多 ${service.remaining} 次调用。`
  const limits = limited
    ? `云端识别每个会话和每个 IP 每天各限 20 次，全站每天限 80 次。全站 30 天预算共 30 元，重试和修复也计次。${remaining}`
    : ''
  return { label, send, limits, limited }
}
