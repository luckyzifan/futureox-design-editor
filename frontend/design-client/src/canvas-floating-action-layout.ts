import { worldToScreen, type CanvasCamera, type CanvasSize } from './canvas-camera'
import { apply } from './geometry'
import type { DesignNode, Matrix } from './model'

export type ScreenSelectionBox = {
  minX: number
  minY: number
  maxX: number
  maxY: number
  centerX: number
  centerY: number
}

const VIEWPORT_MARGIN = 8
const SKETCH_MIN_TOP = 60
const FIGMA_MIN_TOP = 8
const HANDLE_CLEARANCE = 10
const MULTI_EDIT_HEIGHT = 26
const MULTI_EDIT_WIDTH = 148
const BACK_TO_PARENT_HEIGHT = 24
const BACK_TO_PARENT_WIDTH = 136
const SIZE_PILL_CLEARANCE = 34
const VARIANT_BUTTON_SIZE = 24
const SKETCH_VARIANT_BUTTON_SIZE = 17
const ADJACENT_BUTTON_MARGIN = 14

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, Math.max(min, max)))
}

/** Visual screen-space axis-aligned bounding box of a node's 4 local corners.
 * Anchoring floating controls to this box keeps them outside the rendered
 * geometry under arbitrary rotations (90°, 180°, 270°, etc.) and flips. */
export function selectionScreenBox(
  node: Pick<DesignNode, 'width' | 'height'>,
  matrix: Matrix,
  view: CanvasCamera,
): ScreenSelectionBox {
  const corners = [
    { x: 0, y: 0 },
    { x: node.width, y: 0 },
    { x: node.width, y: node.height },
    { x: 0, y: node.height },
  ].map(point => worldToScreen(view, apply(matrix, point)))
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const point of corners) {
    if (point.x < minX) minX = point.x
    if (point.y < minY) minY = point.y
    if (point.x > maxX) maxX = point.x
    if (point.y > maxY) maxY = point.y
  }
  return { minX, minY, maxX, maxY, centerX: (minX + maxX) / 2, centerY: (minY + maxY) / 2 }
}

/** Place Figma's Multi-edit variants toggle cleanly outside the selection box
 * so it never overlaps the top-left resize handle or the layer content. */
export function figmaMultiEditButtonPosition(
  box: ScreenSelectionBox,
  size: CanvasSize,
): { left: number; top: number } {
  const minTop = FIGMA_MIN_TOP
  const maxTop = Math.max(minTop, size.height - 32)
  const preferredTop = box.minY - MULTI_EDIT_HEIGHT - HANDLE_CLEARANCE
  if (preferredTop >= minTop) {
    return {
      left: clamp(box.minX, VIEWPORT_MARGIN, size.width - MULTI_EDIT_WIDTH),
      top: Math.min(preferredTop, maxTop),
    }
  }
  const rightLeft = box.maxX + HANDLE_CLEARANCE
  if (rightLeft <= size.width - 40) {
    return {
      left: clamp(rightLeft, VIEWPORT_MARGIN, size.width - 40),
      top: clamp(box.minY, minTop, maxTop),
    }
  }
  const leftEdge = box.minX - 40 - HANDLE_CLEARANCE
  if (leftEdge >= VIEWPORT_MARGIN) {
    return {
      left: leftEdge,
      top: clamp(box.minY, minTop, maxTop),
    }
  }
  return {
    left: clamp(box.minX, VIEWPORT_MARGIN, size.width - MULTI_EDIT_WIDTH),
    top: clamp(box.maxY + SIZE_PILL_CLEARANCE, minTop, maxTop),
  }
}

/** Place Sketch's Back to Parent chip outside the visual selection top edge. */
export function sketchBackToParentPosition(
  box: ScreenSelectionBox,
  size: CanvasSize,
): { left: number; top: number } {
  const minTop = SKETCH_MIN_TOP
  const maxTop = Math.max(minTop, size.height - 32)
  const left = clamp(box.minX, VIEWPORT_MARGIN, size.width - BACK_TO_PARENT_WIDTH)
  const aboveTop = box.minY - BACK_TO_PARENT_HEIGHT - 6
  if (aboveTop >= minTop) return { left, top: Math.min(aboveTop, maxTop) }
  const belowTop = box.maxY + HANDLE_CLEARANCE
  if (belowTop <= maxTop) return { left, top: belowTop }
  return { left, top: clamp(aboveTop, minTop, maxTop) }
}

/** Place the text-link pill outside the visual bottom edge, clearing the blue
 * W × H size pill (26px tall + 8px gap = 34px). Flips above if clipped at the
 * bottom of the viewport so rotated layers never place the pill inside content. */
export function textLinkPillPosition(
  box: ScreenSelectionBox,
  size: CanvasSize,
  uiMode: 'figma' | 'sketch',
): { left: number; top: number } {
  const minTop = uiMode === 'sketch' ? SKETCH_MIN_TOP : FIGMA_MIN_TOP
  const maxTop = Math.max(minTop, size.height - 32)
  const left = clamp(box.minX, VIEWPORT_MARGIN, size.width - 220)
  const belowTop = box.maxY + SIZE_PILL_CLEARANCE
  if (belowTop <= maxTop) return { left, top: Math.max(minTop, belowTop) }
  const aboveTop = box.minY - SIZE_PILL_CLEARANCE
  if (aboveTop >= minTop) return { left, top: aboveTop }
  return { left, top: clamp(belowTop, minTop, maxTop) }
}

/** Place Figma's component-set Add Variant (+) button outside the visual
 * bottom edge, clearing the W × H size pill. */
export function figmaAddVariantPosition(
  box: ScreenSelectionBox,
  size: CanvasSize,
): { left: number; top: number } {
  const minTop = FIGMA_MIN_TOP
  const maxTop = Math.max(minTop, size.height - 32)
  const left = clamp(box.centerX - VARIANT_BUTTON_SIZE / 2, VIEWPORT_MARGIN, size.width - 32)
  const belowTop = box.maxY + SIZE_PILL_CLEARANCE
  if (belowTop <= maxTop) return { left, top: Math.max(minTop, belowTop) }
  const aboveTop = box.minY - SIZE_PILL_CLEARANCE
  if (aboveTop >= minTop) return { left, top: aboveTop }
  return { left, top: clamp(belowTop, minTop, maxTop) }
}

/** Place Sketch's Add Variant (+) button outside the visual right edge (or
 * flips to the visual left when near the right viewport boundary). */
export function sketchAddVariantPosition(
  box: ScreenSelectionBox,
  size: CanvasSize,
): { left: number; top: number } {
  const minTop = SKETCH_MIN_TOP
  const maxTop = Math.max(minTop, size.height - 32)
  const top = clamp(box.minY, minTop, maxTop)
  const rightLeft = box.maxX + HANDLE_CLEARANCE
  if (rightLeft <= size.width - 32) return { left: Math.max(VIEWPORT_MARGIN, rightLeft), top }
  const leftSide = box.minX - SKETCH_VARIANT_BUTTON_SIZE - HANDLE_CLEARANCE
  if (leftSide >= VIEWPORT_MARGIN) return { left: leftSide, top }
  return { left: clamp(rightLeft, VIEWPORT_MARGIN, size.width - 32), top }
}

/** Place Figma's left/right adjacent-frame (+) buttons on the visual left and
 * right sides of the frame's screen bounding box (matching horizontal adjacent
 * insertion even for 90°-rotated frames), clamped inside the viewport. */
export function adjacentFrameButtonPositions(
  node: Pick<DesignNode, 'width' | 'height'>,
  matrix: Matrix,
  view: CanvasCamera,
  size?: CanvasSize,
): { side: -1 | 1; x: number; y: number }[] {
  const box = selectionScreenBox(node, matrix, view)
  const clampPoint = (x: number, y: number) =>
    size && size.width > 0 && size.height > 0
      ? {
          x: clamp(x, ADJACENT_BUTTON_MARGIN, size.width - ADJACENT_BUTTON_MARGIN),
          y: clamp(y, ADJACENT_BUTTON_MARGIN, size.height - ADJACENT_BUTTON_MARGIN),
        }
      : { x, y }
  return [
    { side: -1 as const, ...clampPoint(box.minX, box.centerY) },
    { side: 1 as const, ...clampPoint(box.maxX, box.centerY) },
  ]
}
