import {
  isRelativeNumericExpression,
  parseNumericAnchorSuffix,
  propertyExpression,
  type NumericAnchorAxis,
  type NumericAnchorFraction,
  type NumericVariables,
} from './numeric-expression'

type SketchGeometryField = NumericAnchorAxis
export type SketchAnchor = NumericAnchorFraction

/** An anchor is input syntax only. The arithmetic parser still owns the number. */
export function sketchNumericAnchor(raw: string, field: SketchGeometryField): { expression: string; anchor: SketchAnchor } | undefined {
  const parsed = parseNumericAnchorSuffix(raw, field)
  if (!parsed) return undefined
  return { expression: parsed.expression, anchor: parsed.anchor }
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
