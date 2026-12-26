import type { Page } from './model'

/** Apply prototype runtime `activeModes` (from global `SET_VARIABLE_MODE`
 * actions) onto page-level `page.variableModes` entries for matching
 * collections so static page modes do not mask live playback mode switches,
 * while preserving unrelated page collections and container/node overrides. */
export function applyRuntimePageVariableModes(
  pages: readonly Page[],
  activeModes: Readonly<Record<string, string>> | undefined,
): Page[] {
  if (!activeModes) return pages as Page[]
  const entries = Object.entries(activeModes)
  if (!entries.length) return pages as Page[]
  let changed = false
  const next = pages.map(page => {
    const pageModes = page.variableModes
    if (!pageModes) return page
    let updated: Record<string, string> | undefined
    for (const [colId, modeId] of entries) {
      if (Object.hasOwn(pageModes, colId) && pageModes[colId] !== modeId) {
        if (!updated) updated = { ...pageModes }
        updated[colId] = modeId
      }
    }
    if (!updated) return page
    changed = true
    return { ...page, variableModes: updated }
  })
  return changed ? next : (pages as Page[])
}
