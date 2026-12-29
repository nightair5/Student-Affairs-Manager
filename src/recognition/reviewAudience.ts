import type { RecognitionResult } from './types'

/** Individual notes point to the action and possibly a shared role heading.
 * A heading alone can be the audience of a whole schedule. Sharing that
 * heading is not enough to borrow the note of a different action. */
export function reviewAudience(result?: RecognitionResult, evidenceIds?: string[]) {
  if (!result || !evidenceIds?.length) return
  const notes = result.ambiguities.filter(note => note.field === '适用对象'
    && note.evidenceIds.some(id => evidenceIds.includes(id)))
  const direct = notes.find(note => note.evidenceIds.includes(evidenceIds[0]))
  const shared = notes.find(note => note.evidenceIds.every(id => evidenceIds.includes(id)))
  const note = direct ?? shared ?? (result.modelName === 'local-rules' ? undefined : notes[0])
  if (result.modelName !== 'local-rules' || !note) return note?.message
  // Older drafts quote the closing punctuation of the role heading too.
  const labelled = /^请核对是否适用：(.+?)[：:]? · (.+)$/u.exec(note.message)
  return labelled ? '原文条件为“' + labelled[1] + '”，请核对“' + labelled[2] + '”是否适用于你。' : note.message
}
