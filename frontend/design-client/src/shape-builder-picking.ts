import { geometry_json } from './generated/design-kernel/design_kernel'
import type { Point } from './model'
import type { ShapeBuilderRegion } from './shape-builder'

/** Sweeps the whole segment between delivered pointer events via the Rust
 * kernel's analytic cubic root isolation and ray-casting hit tester. When a
 * preview `cacheId` is supplied, picking executes in O(1) lookup against the
 * kernel's compiled polynomial/AABB cache without re-serializing regions. */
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
  const response = JSON.parse(
    geometry_json(
      JSON.stringify(
        cacheId !== undefined
          ? { operation: 'shape-builder', mode: 'pick', cacheId, a, b }
          : { operation: 'shape-builder', mode: 'pick', regions, a, b },
      ),
    ),
  ) as { hitRegionIds?: string[] }
  return response.hitRegionIds ?? []
}
