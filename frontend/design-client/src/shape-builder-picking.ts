import { geometry_json } from './generated/design-kernel/design_kernel'
import type { Point } from './model'
import type { ShapeBuilderRegion } from './shape-builder'

/** Maps main-thread region arrays to their verified main-thread WASM PICK_CACHE
 * ID. Never accepts a foreign Worker-realm cacheId, preventing both cache-miss
 * exceptions and cross-session cacheId=1 collisions across WASM instances. */
const mainThreadRegionCache = new WeakMap<readonly ShapeBuilderRegion[], number>()

export function registerMainThreadPickCache(
  regions: readonly ShapeBuilderRegion[],
  cacheId: number | undefined,
): void {
  if (typeof cacheId === 'number' && Number.isFinite(cacheId)) {
    mainThreadRegionCache.set(regions, cacheId)
  }
}

/** Sweeps the whole segment between delivered pointer events via the Rust
 * kernel's analytic cubic root isolation and ray-casting hit tester. When a
 * verified main-thread preview `cacheId` is present, picking executes in O(1)
 * lookup without re-serializing regions; otherwise it compiles & caches the
 * regions once on the main thread (and recovers transparently on LRU eviction). */
export function shapeBuilderSegmentRegions(
  regions: ShapeBuilderRegion[],
  a: Point,
  b: Point,
  cacheId?: number,
): string[] {
  if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) {
    throw Error('Invalid Shape Builder pointer coordinates')
  }
  if (!regions.length) return []
  // Only trust a verified main-thread cacheId registered for this exact regions
  // reference; never pass a caller-supplied Worker-realm cacheId into main-thread WASM.
  void cacheId
  const localCacheId = mainThreadRegionCache.get(regions)
  if (localCacheId !== undefined) {
    try {
      const response = JSON.parse(
        geometry_json(
          JSON.stringify({
            operation: 'shape-builder',
            mode: 'pick',
            cacheId: localCacheId,
            a,
            b,
          }),
        ),
      ) as { hitRegionIds?: string[] }
      return response.hitRegionIds ?? []
    } catch (error) {
      // Main-thread LRU evicted this entry (wasm-bindgen throws Rust Err(String)
      // as a plain string, not an Error instance); clear stale ID and fall back
      // to compiling `regions` below so interactive picking never fails spuriously.
      const message = error instanceof Error ? error.message : String(error)
      if (!/cache expired/i.test(message)) {
        throw error
      }
      mainThreadRegionCache.delete(regions)
    }
  }
  const response = JSON.parse(
    geometry_json(
      JSON.stringify({ operation: 'shape-builder', mode: 'pick', regions, a, b }),
    ),
  ) as { hitRegionIds?: string[]; cacheId?: number }
  registerMainThreadPickCache(regions, response.cacheId)
  return response.hitRegionIds ?? []
}
