import { Immer, current, isDraft, isDraftable, enablePatches } from 'immer'
// Patch listeners are used only by the authored-document producer below.
enablePatches()
const drafting = new Immer({ autoFreeze: false })
export const produceDraft = drafting.produce
export const produceDraftWithPatches = drafting.produceWithPatches
/** One record drafted on its own, for a producer that keeps a large table
 * out of Immer. The same instance, so nothing is frozen or patched here. */
export const createRecordDraft = drafting.createDraft.bind(drafting)
export const finishRecordDraft = drafting.finishDraft.bind(drafting)
export { isDraft as isRecordDraft, isDraftable as isRecordDraftable, current as recordValue }
export function cloneValue<T>(value: T): T {
  // The primitive cases are already independent. Clone object graphs in a
  // single native pass so accessors run once and invalid nested proxies fail.
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'string' ||
      typeof value === 'boolean' || typeof value === 'bigint') return value
  return structuredClone(isDraft(value) ? current(value as object) : value) as T
}
