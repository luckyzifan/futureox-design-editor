/** Per-request, including all regions of a partitioned tile. Never a global
 * last-frame flag: requests can overlap or be cancelled independently. */
export type CpuDisplayQuality = { degradedDisplay?: true }

export function recordCpuQuality(quality: CpuDisplayQuality | undefined, mode: unknown) {
  // Older and WASM-only bridges do not attach the optional native hint.
  if (mode === undefined || mode === 'exact' || mode === 'tiled-exact-aligned') return
  if (mode !== 'degraded-display') throw Error('Invalid native CPU frame mode')
  // Only display jobs receive a quality sink. Do not admit these bytes to
  // an exact readback or a caller that cannot preserve their provenance.
  if (!quality) throw Error('Exact CPU frame unavailable')
  quality.degradedDisplay = true
}

export function completeCpuTile(tile: { cpuDivisor?: number; degradedDisplay?: boolean } | undefined) {
  return !!tile && !tile.degradedDisplay && (tile.cpuDivisor ?? 1) === 1
}
