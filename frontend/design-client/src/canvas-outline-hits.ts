import type { OutlineScene } from './CanvasOutlines'
import { outlineHits } from './CanvasOutlines'
import type { DesignNode, Point } from './model'
import type { ParentMap } from './geometry'
import { shallowSelectionHit } from './selection-hierarchy'

/** Resolve an outline-mode pointer hit. Outline mode only hits rendered
 * outline strokes; deep selection picks the frontmost leaf stroke while a
 * shallow click honors the same group/frame entry rules as normal picking. */
export function hitOutlineTarget(
  source: OutlineScene | null,
  point: Point,
  zoom: number,
  selection: readonly string[],
  parents: ParentMap,
  deep = false,
  eligible?: (node: DesignNode) => boolean,
  includeLocked = false,
): string | undefined {
  if (!source) return undefined
  const entries = outlineHits(source, point, zoom)
    .filter(entry => (includeLocked || !entry.locked) && (!eligible || eligible(source.document.nodes[entry.id])))
  const first = entries[0]
  if (!first) return undefined
  if (deep) return first.id
  return shallowSelectionHit(source.document, selection, first.id, [...first.ancestors, first.id], parents)
}
