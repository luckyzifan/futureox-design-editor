import { cloneValue } from './draft'
import { defaultTextStyle, paint, type DesignDocument, type DesignNode, type TextStyle } from './model'

type SketchTextStyleValue = Partial<TextStyle> & {
  fontSize?: number
  color?: string
  includeColor?: boolean
  includeAlignment?: boolean
}

const TEXT_STYLE_FIELDS: readonly (keyof TextStyle)[] = [
  'verticalAlign', 'textCase', 'paragraphSpacing', 'paragraphIndent', 'list', 'listLevel', 'listSpacing',
  'fontId', 'fallbacks', 'weight', 'italic', 'lineHeight', 'lineHeightPixels', 'lineBoxBaseline',
  'lineHeightAuto', 'letterSpacing', 'wrap', 'wrapStyle', 'truncation', 'maxLines', 'align', 'direction',
  'features', 'variations', 'writingMode', 'leadingTrim', 'hangingPunctuation', 'hangingList',
]

/** Materialize the resolved Sketch shared text style onto a text layer.
 * Mirrors kernel `styleRefs.textStyle` resolution (box sizing and un-included
 * alignment stay local, run overrides are retained) so detaching preserves the
 * currently displayed typography and color. */
export function materializeSketchTextStyle(
  document: DesignDocument,
  node: DesignNode,
  styleId: string,
  styleValue: unknown,
) {
  if (node.kind !== 'text' || !styleValue || typeof styleValue !== 'object' || Array.isArray(styleValue)) return false
  const shared = cloneValue(styleValue) as Record<string, unknown>
  const has = (field: string) => Object.hasOwn(shared, field) && shared[field] !== undefined
  const local: TextStyle = { ...defaultTextStyle(), ...(node.textStyle ? cloneValue(node.textStyle) : {}) }
  const next: Record<string, unknown> = { ...defaultTextStyle() }
  for (const field of TEXT_STYLE_FIELDS) {
    if (has(field)) next[field] = shared[field]
  }
  const preserveLocal = (field: keyof TextStyle) => {
    const value = local[field]
    if (value === undefined) delete next[field]
    else next[field] = value
  }
  // Box sizing and un-included alignment always belong to the receiving layer.
  next.wrap = local.wrap
  if (!has('wrapStyle')) preserveLocal('wrapStyle')
  if (!has('truncation')) preserveLocal('truncation')
  if (!has('maxLines')) preserveLocal('maxLines')
  if (!has('writingMode')) preserveLocal('writingMode')
  if (!has('direction')) preserveLocal('direction')
  const excludeAlignment = shared.includeAlignment === false
  if (excludeAlignment || !has('align')) preserveLocal('align')
  const containers = document.designSystem?.sketchContainers as
    | { sharedStyleFidelity?: Record<string, unknown> }
    | undefined
  const fidelity = !!containers?.sharedStyleFidelity && Object.hasOwn(containers.sharedStyleFidelity, styleId)
  const localBaseline = local.lineBoxBaseline === 'nearest-point' ||
    local.lineBoxBaseline === 'sketch-font-leading' || local.lineBoxBaseline === 'sketch-fixed-advance'
  const sharedBaseline = typeof shared.lineBoxBaseline === 'string' && shared.lineBoxBaseline.length > 0
  if (fidelity || localBaseline || !sharedBaseline) preserveLocal('lineBoxBaseline')
  if ((fidelity || localBaseline) && shared.lineHeightAuto !== false && shared.lineHeightPixels === undefined)
    preserveLocal('lineHeightAuto')
  if (excludeAlignment || !has('verticalAlign')) preserveLocal('verticalAlign')
  node.textStyle = next as TextStyle
  const value = shared as SketchTextStyleValue
  if (typeof value.fontSize === 'number' && Number.isFinite(value.fontSize) &&
      value.fontSize > 0 && value.fontSize <= 1e7) node.fontSize = value.fontSize
  const color = value.includeColor !== false && typeof value.color === 'string' && value.color.length > 0
    ? value.color : undefined
  if (color) node.fills = [paint(color)]
  return true
}
