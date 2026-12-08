import { allParents, inverse, multiply, worldMatrix, type ParentMap } from './geometry'
import type { UiMode } from './interface-preference'
import type { DesignDocument, DesignNode, Matrix } from './model'

export function componentChromeNode(node: DesignNode | undefined): boolean {
  return !!node && !!(node.component || node.instance || node.componentSet)
}

export function componentChromeSelection<T>(mode: UiMode, selection: readonly T[], nodeFor: (item: T) => DesignNode | undefined): boolean {
  return mode === 'figma' && selection.length > 0 && selection.every(item => componentChromeNode(nodeFor(item)))
}

export type AssetPreviewShape = {
  kind: 'rect' | 'ellipse'
  matrix: Matrix
  width: number
  height: number
  fill: string
  opacity: number
  radius: number
  stroke?: string
  strokeWidth?: number
}

const PREVIEW_SHAPES = 32
const PREVIEW_DEPTH = 8

function solidFill(node: DesignNode): { color: string; opacity: number } | undefined {
  const fill = [...node.fills].reverse().find(paint => paint.visible && paint.opacity > 0 && paint.kind === 'solid' && paint.color)
  if (!fill || fill.kind !== 'solid') return
  return { color: fill.color, opacity: Math.max(0, Math.min(1, fill.opacity * node.opacity)) }
}

function solidStroke(node: DesignNode): { color: string; width: number } | undefined {
  const stroke = [...node.strokes].reverse().find(item => item.visible && item.width > 0 && item.paint.visible && item.paint.kind === 'solid' && item.paint.color)
  if (!stroke || stroke.paint.kind !== 'solid') return
  return { color: stroke.paint.color, width: stroke.width }
}

/** Local-space paints of a component subtree. No placeholder stroke is invented. */
export function componentPreviewShapes(doc: DesignDocument, rootId: string, knownParents?: ParentMap): AssetPreviewShape[] {
  const root = doc.nodes[rootId]
  if (!root) return []
  const parents = knownParents ?? allParents(doc)
  let inverseRoot: Matrix
  try { inverseRoot = inverse(worldMatrix(doc, rootId, parents)) } catch { return [] }
  const shapes: AssetPreviewShape[] = []
  const visit = (id: string, depth: number) => {
    if (shapes.length >= PREVIEW_SHAPES || depth > PREVIEW_DEPTH) return
    const node = doc.nodes[id]
    if (!node?.visible) return
    let matrix: Matrix
    try { matrix = multiply(inverseRoot, worldMatrix(doc, id, parents)) } catch { return }
    if (!matrix.every(Number.isFinite) || !(node.width > 0) || !(node.height > 0)) return
    const fill = solidFill(node)
    const stroke = solidStroke(node)
    if ((fill || stroke) && node.kind !== 'group' && node.kind !== 'slice') {
      const text = node.kind === 'text'
      shapes.push({
        kind: node.kind === 'ellipse' ? 'ellipse' : 'rect',
        matrix,
        width: node.width,
        height: text ? Math.min(node.height, Math.max(2, node.fontSize)) : node.height,
        fill: fill?.color ?? 'none',
        opacity: fill?.opacity ?? node.opacity,
        radius: node.kind === 'ellipse' ? 0 : Math.min(node.width / 2, node.height / 2, node.radii?.[0] ?? 0),
        ...(stroke ? { stroke: stroke.color, strokeWidth: stroke.width } : {}),
      })
    }
    if (!node.instance) for (const child of node.children) visit(child, depth + 1)
  }
  visit(rootId, 0)
  return shapes
}
