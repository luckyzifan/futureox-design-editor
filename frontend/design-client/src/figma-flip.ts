import type { DesignDocument, DesignNode, Matrix } from './model'

export type FlipAxis = 'horizontal' | 'vertical'

/** Classify an axis-aligned local reflection. Rotated/oblique mirrors stay
 * with the generic transform path instead of guessing a layout direction. */
export function flipAxisFromLocalDelta(matrix: Matrix): FlipAxis | undefined {
  if (Math.abs(matrix[1]) > 1e-8 || Math.abs(matrix[2]) > 1e-8) return undefined
  if (matrix[0] < 0 && matrix[3] > 0) return 'horizontal'
  if (matrix[0] > 0 && matrix[3] < 0) return 'vertical'
  return undefined
}

function swapStartEnd(value: string): string {
  return value === 'start' ? 'end' : value === 'end' ? 'start' : value
}

/** Mirror the visual flow of a Figma auto layout container. The container's
 * own matrix stays upright (#5060); flow order, padding, alignment and cross
 * axis child alignment carry the reflection instead of layout-owned child
 * transforms that the next layout pass would overwrite. */
export function mirrorAutoLayoutNode(node: DesignNode, axis: FlipAxis, doc?: DesignDocument): boolean {
  const layout = node.layout
  if (!layout || (layout.mode !== 'horizontal' && layout.mode !== 'vertical')) return false
  const affectsMain = (layout.mode === 'horizontal') === (axis === 'horizontal')
  const affectsCross = !affectsMain
  if (affectsMain) {
    if (layout.stackingOrder) layout.stackingOrder = layout.stackingOrder === 'first-on-top' ? 'last-on-top' : 'first-on-top'
    else layout.reverseFlow = !layout.reverseFlow
  }
  const [top, right, bottom, left] = layout.padding
  layout.padding = axis === 'horizontal' ? [top, left, bottom, right] : [bottom, right, top, left]
  if (affectsMain) layout.justify = swapStartEnd(layout.justify) as typeof layout.justify
  if (affectsCross) {
    layout.align = swapStartEnd(layout.align) as typeof layout.align
    for (const id of node.children) {
      const child = doc?.nodes[id]
      if (!child?.sizing?.alignSelf) continue
      child.sizing = { ...child.sizing, alignSelf: swapStartEnd(child.sizing.alignSelf) as typeof child.sizing.alignSelf }
    }
  }
  if (doc && layout.reverseFlow && doc.schemaVersion < 22) doc.schemaVersion = 22
  return true
}
