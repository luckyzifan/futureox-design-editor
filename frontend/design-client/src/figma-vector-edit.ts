import type { Tool } from './engine'
import type { DesignNode } from './model'
import { editablePointNetwork } from './editable-network'

/** Tools that stay inside an entered vector-edit session. A normal pen,
 * lasso, or eraser session never latches, so the design toolbar stays in place. */
export const VECTOR_EDIT_CHROME_TOOLS = new Set<Tool>(['vector', 'pen', 'bend', 'paint-bucket', 'cut', 'vector-lasso', 'eraser'])

/** Next latched state after a tool write. Entering vector edit latches the
 * session; its sub-tools keep the latch (and `scale` keeps it while vertices
 * are selected for proportional vertex/subpath scaling); any other tool clears it. */
export function nextVectorEditLatch(tool: Tool, latched = false, preserveScale = false): boolean {
  return tool === 'vector' || (latched && (VECTOR_EDIT_CHROME_TOOLS.has(tool) || (preserveScale && tool === 'scale')))
}

export function vectorEditChrome(tool: Tool, latched: boolean) {
  const active = tool === 'vector' || (latched && (VECTOR_EDIT_CHROME_TOOLS.has(tool) || tool === 'scale'))
  const nextLatched = tool === 'vector' || (active && (VECTOR_EDIT_CHROME_TOOLS.has(tool) || tool === 'scale'))
  return { active, latched: nextLatched }
}

/** Shortcut context for a live Figma vector-edit session. Entered vector edit
 * keeps its context while switching among Move, Pen, Bend, Bucket, Cut and vertex Scale. */
export function vectorEditShortcutActive(
  tool: Tool,
  editingVertex?: string | null,
  editingVertices?: readonly string[],
  latched = false,
): boolean {
  if (tool === 'vector' || tool === 'bend' || tool === 'paint-bucket' || tool === 'cut') return true
  if (latched && (VECTOR_EDIT_CHROME_TOOLS.has(tool) || tool === 'scale')) return true
  return tool === 'pen' && (!!editingVertex || !!editingVertices?.length)
}

/** Figma ⌘A inside vector edit selects every anchor, not every page layer. */
export function selectAllVectorAnchors(node: DesignNode | undefined, sketch = false): string[] | null {
  if (!node || ['frame', 'group', 'section', 'text', 'slice'].includes(node.kind) ||
      node.booleanOperation || node.children.length || node.instance || node.instanceOrigin || node.component) return null
  try {
    const ids = editablePointNetwork(node, sketch).vertices.map(vertex => vertex.id)
    return ids.length ? ids : null
  } catch {
    return null
  }
}

/** Rectangle corner order matches `radii`: top-left, top-right, bottom-right, bottom-left. */
export function rectangleAnchorCorner(node: DesignNode, point: { x: number; y: number }): 0 | 1 | 2 | 3 | null {
  if (node.kind !== 'rectangle' || node.network || !(node.width > 0) || !(node.height > 0)) return null
  const corners = [
    { index: 0 as const, x: 0, y: 0 },
    { index: 1 as const, x: node.width, y: 0 },
    { index: 2 as const, x: node.width, y: node.height },
    { index: 3 as const, x: 0, y: node.height },
  ]
  let best = corners[0]
  let bestDistance = Infinity
  for (const corner of corners) {
    const distance = Math.hypot(point.x - corner.x, point.y - corner.y)
    if (distance < bestDistance) {
      best = corner
      bestDistance = distance
    }
  }
  const limit = Math.max(1.5, Math.min(node.width, node.height) * 0.45)
  return bestDistance <= limit ? best.index : null
}
