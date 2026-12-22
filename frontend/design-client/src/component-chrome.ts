import { inverse, multiply, worldMatrix } from './geometry'
import type { UiMode } from './interface-preference'
import type { DesignDocument, DesignNode, Matrix } from './model'

export function componentChromeNode(node: DesignNode | undefined): boolean {
  return !!node && !!(node.component || node.instance || node.componentSet)
}

/** Figma draws main components, component sets, and instances with the same
 * purple canvas chrome. Sketch keeps its own selection accent. */
export function componentChromeSelection(mode: UiMode, nodes: readonly (DesignNode | undefined)[]): boolean {
  return mode === 'figma' && nodes.length > 0 && nodes.every(componentChromeNode)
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

function previewFill(node: DesignNode): { color: string; opacity: number } | undefined {
  const fill = [...node.fills].reverse().find(paint => paint.visible && paint.opacity > 0)
  if (!fill) return
  const opacity = Math.max(0, Math.min(1, fill.opacity * node.opacity))
  if (fill.kind === 'solid' && fill.color) return { color: fill.color, opacity }
  if ((fill.kind === 'linear' || fill.kind === 'radial' || fill.kind === 'angular' || fill.kind === 'diamond') && fill.stops?.length) {
    return { color: fill.stops[0].color || '#888888', opacity }
  }
  if (fill.kind === 'image' || fill.kind === 'pattern') return { color: '#9ca3af', opacity }
  return undefined
}

function previewStroke(node: DesignNode): { color: string; width: number } | undefined {
  const stroke = [...node.strokes].reverse().find(item => item.visible && item.width > 0 && item.paint.visible)
  if (!stroke) return
  const color = stroke.paint.kind === 'solid' ? stroke.paint.color : stroke.paint.stops?.[0]?.color
  if (!color) return
  return { color, width: stroke.width }
}

/** Local-space paints of a component subtree. This is a bounded miniature of
 * the authored paints, never a placeholder rectangle or an invented purple
 * stroke that a designer could mistake for the component's real appearance. */
export function componentPreviewShapes(doc: DesignDocument, rootId: string): AssetPreviewShape[] {
  const root = doc.nodes[rootId]
  if (!root) return []
  let inverseRoot: Matrix
  try { inverseRoot = inverse(worldMatrix(doc, rootId)) } catch { return [] }
  const shapes: AssetPreviewShape[] = []
  const visit = (id: string, depth: number) => {
    if (shapes.length >= PREVIEW_SHAPES || depth > PREVIEW_DEPTH) return
    const node = doc.nodes[id]
    if (!node?.visible) return
    let matrix: Matrix
    try { matrix = multiply(inverseRoot, worldMatrix(doc, id)) } catch { return }
    if (!matrix.every(Number.isFinite) || !(node.width > 0) || !(node.height > 0)) return
    const fill = previewFill(node)
    const stroke = previewStroke(node)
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
    for (const child of node.children) visit(child, depth + 1)
  }
  visit(rootId, 0)
  return shapes
}
