import type { UiMode } from './interface-preference'

export const SELECTION_BLUE = '#4597f7'
/** Figma component, component-set, and instance canvas chrome. */
export const COMPONENT_PURPLE = '#9747ff'
// Sketch 2026.4 light appearance. Keep Figma selection colors independent.
export const SKETCH_SELECTION = '#595bff'
export const SKETCH_HANDLE_BORDER = '#ffffff'
export const selectionStroke = (mode: UiMode) => mode === 'sketch' ? SKETCH_SELECTION : SELECTION_BLUE
/** Hover uses the same blue as the selection stroke. It has no handles and no size pill. */
export const HOVER_BLUE = SELECTION_BLUE
export const HOVER_STROKE_PX = 1
/** Screen pixels. Gaps5 measures the box at about 1pt. Members use the same hairline. */
export const SELECTION_UNION_STROKE_PX = 1
export const SELECTION_MEMBER_STROKE_PX = 1
export const SELECTION_HANDLE_PX = 8
/** Small selections shrink fixed-screen handles so the outline never hides
 * the selected content (e.g. a 32px icon at overview zoom). */
export const SELECTION_HANDLE_MIN_PX = 2
export const SELECTION_HANDLE_MIN_EDGE_PX = 5
export function selectionHandleSize(smallerEdgePx: number): number {
  if (!Number.isFinite(smallerEdgePx)) return 0
  // A degenerate zero-size selection (for example a zero-width line) has no
  // visible outline to keep clear, so retain the normal handles. Only tiny
  // positive boxes shrink to zero to protect their content.
  if (smallerEdgePx === 0) return SELECTION_HANDLE_PX
  if (smallerEdgePx < SELECTION_HANDLE_MIN_EDGE_PX) return 0
  return Math.min(SELECTION_HANDLE_PX, Math.max(SELECTION_HANDLE_MIN_PX, smallerEdgePx * 0.4))
}
export function selectionHandleBorder(halfPx: number): number {
  return Math.min(1, Math.max(0, halfPx * 0.25))
}
/** White type on the selection-blue size chip under the box. */
export const SIZE_PILL_TEXT = '#ffffff'
/** Marquee wash measured on the Mac desktop drag. The border is the selection blue. */
export const MARQUEE_FILL = '#dce9f5'
/** Keyboard box selection is a separate accessibility affordance from the
 * pointer marquee. Figma desktop draws it in pink with a dashed screen-space
 * border and a hollow square cursor. */
export const KEYBOARD_SELECTION_PINK = '#ff24bd'
export const KEYBOARD_MARQUEE_FILL = 'rgba(255, 36, 189, 0.12)'
/** Screen pixels. Dashes stay 1:1 with the cursor at every canvas zoom. */
export const KEYBOARD_MARQUEE_DASH_PX = 4
export const KEYBOARD_CURSOR_SIZE_PX = 10
export const KEYBOARD_CURSOR_STROKE_PX = 1.5

export function srgbUnit(hex: string): [number, number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16)
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255, 1]
}

export function selectionOutlinePlan(count: number) {
  return {
    color: SELECTION_BLUE,
    hoverColor: HOVER_BLUE,
    unionStrokePx: SELECTION_UNION_STROKE_PX,
    memberStrokePx: count > 1 ? SELECTION_MEMBER_STROKE_PX : 0,
    hoverStrokePx: HOVER_STROKE_PX,
    handles: count > 0,
    handlePx: SELECTION_HANDLE_PX,
    sizePill: count > 0 ? 'accent' as const : null,
    sizePillText: SIZE_PILL_TEXT,
  }
}
