import type { DesignNode } from './model'

const OFFSET_PATH_KINDS = new Set<DesignNode['kind']>([
  'vector', 'rectangle', 'ellipse', 'polygon', 'star', 'line',
])

/** Selections whose authored geometry the kernel offset path bake supports. */
export function isOffsetPathSupportedNode(node: DesignNode | undefined): boolean {
  if (!node || !OFFSET_PATH_KINDS.has(node.kind)) return false
  return !node.children.length &&
    !node.instance &&
    !node.instanceOrigin &&
    !node.component &&
    !node.componentSet &&
    !node.booleanOperation &&
    !node.vectorBrush &&
    !node.dynamicStroke &&
    !node.connector &&
    !node.repeat &&
    !node.strokeWeights &&
    !node.strokes.some(stroke => stroke.sideWeights) &&
    !node.mask &&
    !node.maskChain &&
    !node.board &&
    !node.spatial &&
    !node.textPath
}
