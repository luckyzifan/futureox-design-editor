import type { DesignNode } from './model'

/** Sufficient proof of an empty resolved alpha mask, not pixel-alpha picking.
 * Unknown modes, paints and render sources retain the geometric fallback.
 */
export function isEmptyLeafAlphaMask(n: DesignNode): boolean {
  if (
    !n.mask ||
    (n.maskType !== undefined && n.maskType !== 'alpha') ||
    n.blend !== 'normal' ||
    n.children.length !== 0 ||
    n.strokes.length !== 0 ||
    n.effects.length !== 0
  )
    return false
  // Group/text keep their compositing fallback unless the resolved leaf has
  // no independent content-producing features and its emptiness is provable.
  if (n.kind === 'group' || n.kind === 'text') {
    if (n.network || n.textPath || n.component || n.componentSet || n.instance || n.instanceOrigin ||
        n.booleanOperation || n.bindings || n.styleRefs || n.spatial || n.vectorGeometry ||
        n.vectorBrush || n.dynamicStroke || n.repeat || n.board || n.connector)
      return false
    const plainSolid = n.fills.every(p => p.kind === 'solid' && p.blend === 'normal')
    if (!plainSolid) return false
    if (n.kind === 'group')
      return n.fills.every(p => p.visible === false || p.opacity === 0)
    if (n.textRuns?.length || n.textStyle?.list) return false
    return n.text === '' || (n.fills.length > 0 && n.fills.every(p => p.opacity === 0))
  }
  switch (n.kind) {
    case 'frame':
    case 'section':
    case 'rectangle':
    case 'ellipse':
    case 'polygon':
    case 'star':
    case 'line':
    case 'vector':
      return n.fills.every(
        (p) =>
          p.kind === 'solid' && p.blend === 'normal' && (p.visible === false || p.opacity === 0),
      )
    default:
      return false
  }
}
