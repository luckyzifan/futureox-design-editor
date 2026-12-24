import type { Paint } from './model'

/** #5150 stores Frame/Symbol container Tints as an explicit
 * `sketch-instance-tint` paint inside `n.fills` so their real gradient or
 * image fills stay backgrounds. Every inspector that renders or edits the
 * fills list must exclude that placeholder (#5838): editing it as a regular
 * fill would destroy the Tints section's solid color control. */
export const SKETCH_INSTANCE_TINT_ID = 'sketch-instance-tint'

export function isSketchInstanceTintPaint(paint: { id?: string }): boolean {
  return paint.id === SKETCH_INSTANCE_TINT_ID
}

/** Editable fill rows with their original model indices, tint placeholder
 * excluded so visibility, reorder and delete controls keep addressing the
 * real `n.fills` slots. */
export function editableFillRows(fills: readonly Paint[]): { paint: Paint; index: number }[] {
  return fills
    .map((paint, index) => ({ paint, index }))
    .filter(row => !isSketchInstanceTintPaint(row.paint))
}

/** Sketch 2026.4.2: plain groups own no Fills of their own. Their solid
 * fills are Tints (SketchStyleSections `plainGroupTintHost`), so the Fills
 * section must not render for them (#5838). */
export function isPlainSketchGroupTintHost(node: { kind: string; booleanOperation?: unknown; instance?: unknown }): boolean {
  return node.kind === 'group' && !node.booleanOperation && !node.instance
}
