import type { CanvasCamera } from '../canvas-camera'
import type { CompositeItem } from './gpu/tile-compositor'
import { compositeDrawPlan, compositeRasterQuad } from './gpu/composite-draw-plan'

export type CompositeCacheTile = CompositeItem['tile'] & {
  document?: object; revision: number; residentDevice?: Readonly<{ client: object; key: string }>
}
export type CompositeCacheOwner = {
  document: object; revision: number; pageId: string; epoch: number; backend: string
  client: object | null; resident: boolean; deviceKey?: string; visible: boolean
  view: CanvasCamera; width: number; height: number; dpr: number
}
export type CompositeCacheFrame<T extends CompositeCacheTile> = CompositeCacheOwner & {
  items: readonly (Omit<CompositeItem, 'tile'> & { tile: T })[]
}

type CompositeContributorCacheEntry = {
  items: readonly (Omit<CompositeItem, 'tile'> & { tile: CompositeCacheTile })[]
  viewX: number; viewY: number; zoom: number; width: number; height: number; dpr: number
  used: Set<unknown>
}
/** Committed frames have new identity; the filtered list and geometry snapshot
 * still guard calls that reuse a frame after live/ready/current changed. */
const contributorCache = new WeakMap<object, CompositeContributorCacheEntry>()

/** Cache use is actual visible fragment ownership, not intersection alone.
 * Never infer a replacement from a new delivery that has not become ready on
 * this live device. A stale frame cannot confer use on a newer camera/owner. The
 * returned Set is shared for identical validated inputs and is read-only to callers.
 */
export function visibleCompositeContributors<T extends CompositeCacheTile>(
  frame: CompositeCacheFrame<T> | null, current: CompositeCacheOwner | null,
  live: ReadonlyMap<string, T>, ready: ReadonlySet<string>,
): Set<T> {
  if (!frame || !current || !current.client || !current.visible ||
      (['document', 'revision', 'pageId', 'epoch', 'backend', 'client', 'resident', 'deviceKey', 'visible', 'width', 'height', 'dpr'] as const)
        .some(key => !Object.is(frame[key], current[key])) ||
      (['x', 'y', 'zoom'] as const).some(key => !Object.is(frame.view[key], current.view[key])) ||
      ![frame.width, frame.height, frame.dpr].every(value => Number.isFinite(value) && value > 0)) return new Set<T>()
  const items = frame.items.filter(item => {
    const tile = item.tile
    return item.active && live.get(tile.key) === tile && ready.has(tile.key) &&
      tile.document === current.document && tile.revision === current.revision &&
      (!current.resident || Number.isSafeInteger(tile.gpuTile) && tile.gpuTile! > 0 && !!current.deviceKey &&
        tile.residentDevice?.client === current.client && tile.residentDevice.key === current.deviceKey)
  })
  const cached = contributorCache.get(frame)
  if (cached && cached.items.length === items.length &&
      Object.is(cached.viewX, frame.view.x) && Object.is(cached.viewY, frame.view.y) &&
      Object.is(cached.zoom, frame.view.zoom) && Object.is(cached.width, frame.width) &&
      Object.is(cached.height, frame.height) && Object.is(cached.dpr, frame.dpr) &&
      items.every((item, index) => item === cached.items[index])) return cached.used as Set<T>
  const used = new Set<T>()
  for (const row of compositeDrawPlan(items, frame.view, frame.width, frame.height))
    if (compositeRasterQuad(row.placement, row.clip, frame.width, frame.height, frame.dpr)) used.add(row.item.tile as T)
  contributorCache.set(frame, { items, viewX: frame.view.x, viewY: frame.view.y, zoom: frame.view.zoom,
    width: frame.width, height: frame.height, dpr: frame.dpr, used })
  return used
}

/** Touch only still-owned contributors, preserving their relative Map order.
 * This also preserves stable equal-layer/equal-density painter ordering. */
export function touchCompositeContributors<T extends { key: string }>(live: ReadonlyMap<string, T>, used: ReadonlySet<T>): Map<string, T> {
  const next = new Map(live)
  if (!used.size || live.size < 2) return next
  for (const [key, tile] of live) if (used.has(tile)) { next.delete(key); next.set(key, tile) }
  return next
}
