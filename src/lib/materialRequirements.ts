import type { WorkspaceV8 } from '../domain/v2/types'

export interface MaterialRequirements {
  name: string
  taskIds: readonly string[]
  lines: readonly string[]
  quotes: readonly string[]
}

function values(entries: string[]) {
  return Array.isArray(entries)
    ? [...new Set(entries.flatMap(entry => typeof entry === 'string' && entry.trim() ? [entry.trim()] : []))]
    : []
}

// Read confirmed material facts, never inferred labels from the task title.
// Only display a quote from the same commit, source version and evidence ID.
export function confirmedMaterialRequirements(workspace?: WorkspaceV8 | null) {
  const result = new Map<string, MaterialRequirements>()
  if (!workspace?.materials.length) return result
  const created = new Map(workspace.historyRecords.filter(row => row.entityType === 'material' && row.action === 'created')
    .map(row => [row.entityId, row.sourceVersionId]))
  const versions = new Map(workspace.sourceVersions.map(version => [version.id, version.rawText]))
  const evidence = new Map(workspace.evidenceRefs.map(ref => [ref.id, ref]))
  for (const material of workspace.materials) {
    const formats = values(material.formatRequirements)
    const naming = values(material.namingRequirements)
    const lines: string[] = []
    if (formats.length) lines.push(formats.length === 1 ? '格式 ' + formats[0] : '格式涉及 ' + formats.join('、') + '（请核对原文）')
    if (naming.length) lines.push('命名要求 ' + naming.join('、'))
    if (material.quantity !== null && Number.isSafeInteger(material.quantity) && material.quantity > 0) lines.push('数量 ' + material.quantity)
    if (!lines.length && material.required !== false) continue

    const quotes = new Set<string>()
    const version = created.get(material.id)
    const original = version && versions.get(version)
    const tempId = material.legacyData?.recognitionTempId
    const ids = material.legacyData?.evidenceIds
    if (original && typeof tempId === 'string' && tempId && Array.isArray(ids)
      && material.id.startsWith('material:') && material.id.endsWith(':' + tempId)) {
      const draftId = material.id.slice('material:'.length, -(tempId.length + 1))
      for (const id of ids) {
        if (typeof id !== 'string') continue
        const ref = evidence.get('evidence:' + draftId + ':' + id)
        if (ref?.sourceVersionId === version && ref.legacyData?.recognitionEvidenceId === id
          && ref.quotedText && original.includes(ref.quotedText)) quotes.add(ref.quotedText)
      }
    }
    if (material.required === false && quotes.size) lines.unshift('已选材料，请核对适用要求')
    if (!lines.length) continue
    result.set(material.id, { name: material.name, taskIds: [...material.relatedTaskIds], lines, quotes: [...quotes] })
  }
  return result
}
