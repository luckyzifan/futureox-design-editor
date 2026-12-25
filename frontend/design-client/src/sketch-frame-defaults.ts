import { canvasDropFrame } from './canvas-drop'
import { allParents, type ParentMap } from './geometry'
import { paint, type DesignDocument, type DesignNode } from './model'

/** Sketch alternates two soft blue tints for nested Frames so deeper nesting
 * stays visually distinct from its parent. Top-level frames stay white. */
export const SKETCH_NESTED_FRAME_FILLS = ['#bfdcff', '#d7e8ff'] as const

export function sketchNestedFrameFill(
  doc: DesignDocument,
  parentId: string | undefined,
  parents: ParentMap = allParents(doc),
): string | undefined {
  if (!parentId) return undefined
  let depth = 0
  for (let at: string | undefined = parentId; at && doc.nodes[at]; at = parents.get(at)) {
    if (doc.nodes[at].kind === 'frame') depth += 1
  }
  if (depth === 0) return undefined
  return SKETCH_NESTED_FRAME_FILLS[(depth - 1) % SKETCH_NESTED_FRAME_FILLS.length]
}

function tintSketchFrameNode(doc: DesignDocument, node: DesignNode, parentId: string | undefined) {
  const tint = sketchNestedFrameFill(doc, parentId)
  if (!tint) return
  node.fills = [{ ...(node.fills[0] ?? paint(tint)), color: tint, opacity: 1, visible: true }]
}

export function applySketchNestedFrameFill(doc: DesignDocument, nodeId: string, parentId: string | undefined) {
  const node = doc.nodes[nodeId]
  if (node) tintSketchFrameNode(doc, node, parentId)
}

export function applySketchPreviewFrameTint(
  doc: DesignDocument,
  page: string,
  node: DesignNode,
  bounds: { x: number; y: number; width: number; height: number },
) {
  const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
  tintSketchFrameNode(doc, node, canvasDropFrame(doc, page, [], center))
}
