import { resizeInBasis } from './canvas-view'
import type { Drag } from './canvas-types'
import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { allowResizeFlip } from './figma-preferences'
import type { Matrix, Point } from './model'
import { transformCursor } from './selection-handles'

/** Basis, handle and modifier contract for a resize/scale gesture. */
export function resizeGestureArgs(
  editor: Editor,
  d: Drag,
  e: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean },
  p: Point,
): Parameters<typeof resizeInBasis> | null {
  if (d.kind !== 'resize' && d.kind !== 'scale') return null
  const snapPixels = d.kind !== 'scale' && editor.state.snapPixels
  const flip = allowResizeFlip(interfacePreference.getSnapshot())
  const constrained = d.ids.length > 0 && d.ids.every(id => !!editor.state.doc.nodes[id]?.constrainProportions)
  if (d.basis && d.localBox) {
    if (d.ids.length === 1 && !editor.state.doc.nodes[d.ids[0]]) return null
    return [d.basis, d.localBox, d.start, p, d.handle || 0,
      d.kind === 'scale' || (!e.ctrlKey && (constrained || e.shiftKey)),
      e.altKey,
      // Control suspends object snap and the aspect lock. Layer and frame
      // pixel snapping still follows the preference.
      snapPixels, undefined, d.view.zoom, flip]
  }
  return [[1, 0, 0, 1, d.box.x, d.box.y], { x: 0, y: 0, width: d.box.width, height: d.box.height },
    d.start, p, d.handle || 0,
    d.kind === 'scale' || (!e.ctrlKey && (constrained || e.shiftKey)), e.altKey,
    snapPixels, undefined, d.view.zoom, flip]
}

/** Signed uniform scale factor clamped to the supported range. Crossing the
 * anchor or opposite edge mirrors the raw handle transform; keeping that sign
 * clamps at the minimum instead of bouncing outward with the absolute
 * determinant. */
export function scaleGestureFactor(basis: Matrix, transform: Matrix, magnitude: number): number {
  const axisSign = (x: number, y: number) => {
    const length2 = x * x + y * y
    if (!(length2 > 1e-12)) return 1
    const scale = ((transform[0] * x + transform[2] * y) * x + (transform[1] * x + transform[3] * y) * y) / length2
    return scale < 0 ? -1 : 1
  }
  const sign = axisSign(basis[0], basis[1]) < 0 || axisSign(basis[2], basis[3]) < 0 ? -1 : 1
  return Math.max(.01, Math.min(1e4, magnitude * sign))
}

/** Screen-space direction of the handle a resize gesture grabbed. Local
 * corner diagonals and edge normals turn with the live gesture matrix, so a
 * drag across the opposite edge mirrors the double arrow like Figma. */
export function resizeTransformCursor(d: Drag, transform: Matrix, p: Point): string {
  if (d.kind === 'rotate') {
    const center = d.rotationCenter
    const angle = center ? Math.atan2(p.y - center.y, p.x - center.x) * 180 / Math.PI : 0
    return transformCursor('rotate', angle + 90)
  }
  const handle = d.handle ?? 0
  const basis = d.basis && d.localBox ? d.basis : ([1, 0, 0, 1, d.box.x, d.box.y] as Matrix)
  const [dx, dy] = handle >= 4
    ? ([[1, 0], [0, 1], [-1, 0], [0, -1]] as const)[handle - 4] ?? [1, 0]
    : ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const)[handle] ?? [1, 1]
  // Baseline world direction of this local axis, then the gesture's turn.
  const worldX = basis[0] * dx + basis[2] * dy, worldY = basis[1] * dx + basis[3] * dy
  const liveX = transform[0] * worldX + transform[2] * worldY,
    liveY = transform[1] * worldX + transform[3] * worldY
  const angle = Math.atan2(liveY, liveX) * 180 / Math.PI
  return transformCursor('resize', handle >= 4 ? angle + 90 : angle)
}
