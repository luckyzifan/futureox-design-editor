import type { CompositeItem, CompositeTile } from './gpu/tile-compositor'

/** Repaint may change only the camera or overlay. Prove the exact sequence
 * of resident slots before skipping bookkeeping. Count + membership alone
 * is insufficient because a composite can repeat a serial across clips.
 * Never cache a frame, a texture or an ACK across calls. */
export function residentTileChanges(
  page: readonly CompositeItem[],
  moving: readonly CompositeTile[] | undefined,
  standby: readonly CompositeTile[] | undefined,
  published: ReadonlyMap<number, { key: string; gpuTile: number }>,
) {
  if (!moving?.length && !standby?.length && published.size === page.length) {
    let matched = 0
    for (const serial of published.keys()) {
      if (page[matched].tile.serial !== serial) break
      matched++
    }
    if (matched === page.length) return undefined
  }

  // Snapshot ownership before notifying any importer. Page tiles come
  // first, even when a moving layer uses the very same tile or handle.
  const pageCount = page.length
  const tiles = new Array<CompositeTile>(pageCount + (moving?.length ?? 0) + (standby?.length ?? 0))
  const serials = new Set<number>(), handles = new Set<number>()
  for (let index = 0; index < tiles.length; index++) {
    const tile = index < pageCount ? page[index].tile :
      (moving?.[index - pageCount] ?? standby?.[index - pageCount - (moving?.length ?? 0)])
    if (!tile) throw new Error('Missing resident tile')
    tiles[index] = tile
    serials.add(tile.serial)
    if (tile.gpuTile !== undefined) handles.add(tile.gpuTile)
  }
  return { tiles, pageCount, serials, handles }
}
