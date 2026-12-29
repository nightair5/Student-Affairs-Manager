import type { IndexedDbWorkspaceRepository } from './repository'
import { createWorkspaceData } from './workspace'

export async function clearWorkspace(repository: IndexedDbWorkspaceRepository) {
  // A missing "current" record means first run and can trigger legacy import.
  // Replace it in one validated write with a deliberately empty workspace.
  return repository.importAndReplace(repository.exportJson(createWorkspaceData([], [])))
}

export interface PendingClear {
  file: null
  busy: boolean
}

export function createClearConfirmation(render: (value: PendingClear | null) => void, notify: (message: string) => void) {
  let selected: PendingClear | null = null
  function finish(message: string) {
    selected = null
    render(null)
    notify(message)
  }
  return {
    open() {
      if (selected) return
      notify('')
      selected = { busy: false, file: null }
      render(selected)
    },
    cancel() {
      if (selected && !selected.busy) finish('已取消清空，本机数据未更改。')
    },
    async confirm(expected: PendingClear, clear: () => Promise<void>) {
      if (selected !== expected || selected.busy) return
      selected = { busy: true, file: null }
      render(selected)
      try {
        await clear()
        finish('已清空本机工作区。已有的迁移备份仍然保留。')
      } catch {
        finish('清空失败，请检查本机存储并重试。')
      }
    },
  }
}
