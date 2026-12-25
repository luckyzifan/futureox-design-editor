import { isRelativeNumericExpression, propertyExpression, type NumericVariables } from './numeric-expression'

type SketchGeometryField = 'x' | 'y' | 'width' | 'height'
export type SketchAnchor = 0 | 0.5 | 1

/** An anchor is input syntax only. The arithmetic parser still owns the number. */
export function sketchNumericAnchor(raw: string, field: SketchGeometryField): { expression: string; anchor: SketchAnchor } | undefined {
  const text = raw.trim()
  const last = text.at(-1)?.toLowerCase() ?? ''
  if (!last || !'lrtbcm'.includes(last)) return
  const expression = text.slice(0, -1).trimEnd()
  // A plain length ending in pt/em/rem is still an ordinary numeric expression.
  if (!/(?:[0-9.)%]|px|pt|pc|in|mm|cm|rem|em)$/i.test(expression)) return
  const horizontal = field === 'x' || field === 'width'
  if (last !== 'c' && last !== 'm' && !(horizontal ? 'lr' : 'tb').includes(last))
    throw new Error('该边缘后缀不适用于此字段')
  return { expression, anchor: last === 'c' || last === 'm' ? 0.5 : 'rb'.includes(last) ? 1 : 0 }
}

/** Work in the displayed frame coordinates, including any group translation.
 * The argument of a relative expression is the selected edge's distance.
 */
export function sketchAnchorPosition(expression: string, anchor: SketchAnchor, original: number,
    frameSize: number, layerSize: number, variables?: NumericVariables) {
  const span = frameSize - layerSize
  const origin = span * anchor
  const direction = anchor === 1 ? -1 : 1
  const distance = (original - origin) * direction
  return origin + direction * propertyExpression(expression, distance, 'length', variables)
}

export function sketchAnchorSize(expression: string, original: number, parentSize: number | undefined, variables?: NumericVariables) {
  const useParent = parentSize !== undefined && expression.includes('%') && !isRelativeNumericExpression(expression)
  return propertyExpression(expression, useParent ? parentSize : original, 'length', variables)
}
