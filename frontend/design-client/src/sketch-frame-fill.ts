import { allParents, type ParentMap } from './geometry'
import type { DesignDocument } from './model'

/** Sketch alternates two blue shades for newly drawn nested frames. */
export const SKETCH_NESTED_FRAME_FILLS = ['#d6defd', '#88a1ff'] as const

export function sketchFrameNestingDepth(
  doc: DesignDocument,
  id: string | undefined,
  parents: ParentMap = allParents(doc),
): number {
  let depth = 0
  for (let at = id; at && doc.nodes[at]; at = parents.get(at)) {
    const node = doc.nodes[at]
    if (node.kind === 'frame' && !node.graphic) depth++
  }
  return depth
}

export function sketchNestedFrameFill(depth: number): string {
  if (!(depth > 0)) return '#ffffff'
  return SKETCH_NESTED_FRAME_FILLS[(depth - 1) % SKETCH_NESTED_FRAME_FILLS.length]
}
