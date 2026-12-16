import { Immer, current, isDraft, enablePatches } from 'immer'
// Patch listeners are used only by the authored-document producer below.
enablePatches()
const drafting = new Immer({ autoFreeze: false })
export const produceDraft = drafting.produce
export const produceDraftWithPatches = drafting.produceWithPatches
export function cloneValue<T>(value: T): T {
  // The primitive cases are already independent. Clone object graphs in a
  // single native pass so accessors run once and invalid nested proxies fail.
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'string' ||
      typeof value === 'boolean' || typeof value === 'bigint') return value
  return structuredClone(isDraft(value) ? current(value as object) : value) as T
}
