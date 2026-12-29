import { MAX_WORKSPACE_IMPORT_BYTES } from './repository'

// Once replacement has succeeded, continuing to edit the old in-memory
// workspace could write stale tasks into the new one. Pause until reload.
export async function replaceAndRead<T>(
  replace: () => Promise<unknown>, read: () => Promise<T | null>, pause: () => void,
): Promise<T> {
  await replace()
  const restored = await read().catch(() => null)
  if (restored === null) {
    pause()
    throw new Error('WORKSPACE_REPLACED_UNREADABLE')
  }
  return restored
}

export interface PendingImport {
  file: Pick<File, 'name' | 'size' | 'text'>
  busy: boolean
}

// Keep the file in memory only. Selecting it must not read or replace a workspace.
export function createWorkspaceImport(render: (value: PendingImport | null) => void, notify: (message: string) => void) {
  let selected: PendingImport | null = null
  function finish(message: string) {
    selected = null
    render(null)
    notify(message)
  }
  return {
    select(file: PendingImport['file']) {
      if (selected) return
      if (file.size > MAX_WORKSPACE_IMPORT_BYTES) {
        notify('导入失败，JSON 备份不能超过 5 MB。')
        return
      }
      notify('')
      selected = { file, busy: false }
      render(selected)
    },
    cancel() {
      if (selected && !selected.busy) finish('已取消导入，本机数据未更改。')
    },
    async confirm(expected: PendingImport, replace: (serialized: string) => Promise<void>) {
      if (selected !== expected || selected.busy) return
      selected = { file: selected.file, busy: true }
      render(selected)
      let contents: string
      try {
        contents = await selected.file.text()
      } catch {
        finish('无法读取备份，本机数据未更改。请重新选择文件。')
        return
      }
      try {
        await replace(contents)
        finish('已校验并导入备份，本机工作区已替换。')
      } catch {
        // The repository may have completed the write before a read-back failed.
        finish('未能确认导入结果。请刷新核对本机数据，并检查备份格式和存储空间后重试。')
      }
    },
  }
}
