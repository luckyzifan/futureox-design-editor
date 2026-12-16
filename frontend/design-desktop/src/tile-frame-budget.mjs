// Launch-only pin for the tile fill scheduler's per-frame time budget. Without
// it the budget derives from the window display's refresh rate that the host
// forwards (`--desktop-display-frequency`, including bounded decimals such as
// 119.88 Hz; min(16 ms, 1000/Hz)); renderer storage, documents and render
// requests never set one.
export const MIN_TILE_FRAME_BUDGET_MS = 1
export const MAX_TILE_FRAME_BUDGET_MS = 34

/** Strict decimal integer, no sign, no whitespace, no leading zero. `auto` and
 * an unset variable both keep the refresh-rate derivation. An invalid value
 * fails closed instead of silently falling back. */
export function parseTileFrameBudgetMs(value) {
  if (value === undefined || value === 'auto') return undefined
  const invalid = () => new TypeError(`CORE_TILE_FRAME_BUDGET_MS must be auto or a decimal integer from ${MIN_TILE_FRAME_BUDGET_MS} to ${MAX_TILE_FRAME_BUDGET_MS} ms`)
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) throw invalid()
  const budget = Number(value)
  if (!Number.isSafeInteger(budget) || String(budget) !== value || budget < MIN_TILE_FRAME_BUDGET_MS || budget > MAX_TILE_FRAME_BUDGET_MS) throw invalid()
  return budget
}

export function selectTileFrameBudgetMs(value) {
  return parseTileFrameBudgetMs(value)
}
