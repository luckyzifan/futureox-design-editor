import type { Bounds, Point } from './model'
import type { SmartSnapResult } from './canvas-smart-guides'
import { snapMove } from './canvas-view'

/** tan(22.5°) = sqrt(2) - 1, dividing 0°/45°/90° octants cleanly. */
const OCTANT_SLOPE = Math.SQRT2 - 1

export type ShiftMoveConstraint = {
  dx: number
  dy: number
  axes: { x: boolean; y: boolean }
  diagonal: boolean
  signX: 1 | -1
  signY: 1 | -1
}

/** Constrain pointer drag deltas to 8-way 0° / 45° / 90° octants when Shift is
 * held (Figma 126 official Shift+Drag movement behavior). */
export function constrainShiftMoveDelta(
  rawDx: number,
  rawDy: number,
  shiftKey: boolean,
): ShiftMoveConstraint {
  const signX: 1 | -1 = rawDx < 0 ? -1 : 1
  const signY: 1 | -1 = rawDy < 0 ? -1 : 1
  if (!shiftKey) {
    return { dx: rawDx, dy: rawDy, axes: { x: true, y: true }, diagonal: false, signX, signY }
  }
  const ax = Math.abs(rawDx)
  const ay = Math.abs(rawDy)
  if (ax === 0 && ay === 0) {
    return { dx: 0, dy: 0, axes: { x: false, y: true }, diagonal: false, signX: 1, signY: 1 }
  }
  if (ay <= ax * OCTANT_SLOPE) {
    return { dx: rawDx, dy: 0, axes: { x: true, y: false }, diagonal: false, signX, signY }
  }
  if (ax <= ay * OCTANT_SLOPE) {
    return { dx: 0, dy: rawDy, axes: { x: false, y: true }, diagonal: false, signX, signY }
  }
  const magnitude = (ax + ay) / 2
  return {
    dx: signX * magnitude,
    dy: signY * magnitude,
    axes: { x: true, y: true },
    diagonal: true,
    signX,
    signY,
  }
}

/** Holding Ctrl during drag pauses pixel grid snapping alongside object smart guides. */
export function dragPixelSnapEnabled(snapPixels: boolean, ctrlKey: boolean): boolean {
  return snapPixels && !ctrlKey
}

export type ConstrainedMoveSnapOutcome = {
  snapped: Point
  dx: number
  dy: number
  guidedX: boolean
  guidedY: boolean
  showX: boolean
  showY: boolean
  snapResult?: SmartSnapResult
  constraintChanged: boolean
}

/** Resolve Shift 0°/45°/90° constraint, Ctrl snap-pause, smart guides, and pixel snapping. */
export function resolveConstrainedMoveSnap(options: {
  box: Bounds
  rawDx: number
  rawDy: number
  shiftKey: boolean
  ctrlKey: boolean
  snap: boolean
  snapPixels: boolean
  zoom: number
  snapGuides?: (moving: Bounds, threshold: number) => SmartSnapResult | undefined
  snapMoveFn?: typeof snapMove
}): ConstrainedMoveSnapOutcome {
  const { box, rawDx, rawDy, shiftKey, ctrlKey, snap, snapPixels, zoom, snapGuides, snapMoveFn = snapMove } = options
  const constrained = constrainShiftMoveDelta(rawDx, rawDy, shiftKey)
  let dx = constrained.dx
  let dy = constrained.dy
  const moveAxes = constrained.axes
  let guidedX = false
  let guidedY = false
  let snapResult: SmartSnapResult | undefined

  if (snap && !ctrlKey && snapGuides) {
    const result: SmartSnapResult = snapGuides(
      { x: box.x + dx, y: box.y + dy, width: box.width, height: box.height },
      6 / zoom,
    ) ?? { dx: 0, dy: 0, guides: [null, null] }
    snapResult = result
    const rawGuidedX = moveAxes.x && !!(result.guides[0] || result.gaps?.[0])
    const rawGuidedY = moveAxes.y && !!(result.guides[1] || result.gaps?.[1])
    if (constrained.diagonal && (rawGuidedX || rawGuidedY)) {
      // Keep the 45° diagonal locked when a smart guide engages on one axis.
      const axisSign = constrained.signX * constrained.signY
      if (rawGuidedX && (!rawGuidedY || Math.abs(result.dx) <= Math.abs(result.dy))) {
        dx += result.dx
        dy += result.dx * axisSign
        guidedX = true
        guidedY = rawGuidedY && Math.abs(result.dy - result.dx * axisSign) < 1e-6
      } else if (rawGuidedY) {
        dy += result.dy
        dx += result.dy * axisSign
        guidedY = true
        guidedX = rawGuidedX && Math.abs(result.dx - result.dy * axisSign) < 1e-6
      }
    } else {
      guidedX = rawGuidedX
      guidedY = rawGuidedY
      if (guidedX) dx += result.dx
      if (guidedY) dy += result.dy
    }
  }

  const pixelSnap = dragPixelSnapEnabled(snapPixels, ctrlKey)
  let snapped: Point
  if (constrained.diagonal) {
    if (pixelSnap && !guidedX && !guidedY) {
      const snappedX = snapMoveFn(box, { x: dx, y: dy }, true, { x: true, y: false }, zoom)
      const shiftDelta = snappedX.x - dx
      snapped = { x: snappedX.x, y: dy + shiftDelta * constrained.signX * constrained.signY }
    } else {
      snapped = { x: dx, y: dy }
    }
  } else {
    snapped = snapMoveFn(
      box,
      { x: dx, y: dy },
      pixelSnap,
      { x: moveAxes.x && !guidedX, y: moveAxes.y && !guidedY },
      zoom,
    )
  }

  const constraintChanged =
    constrained.diagonal
      ? Math.abs(constrained.dx - rawDx) > 1e-9 || Math.abs(constrained.dy - rawDy) > 1e-9
      : (!moveAxes.x && rawDx !== 0) || (!moveAxes.y && rawDy !== 0)

  return {
    snapped,
    dx,
    dy,
    guidedX,
    guidedY,
    showX: moveAxes.x && (constrained.diagonal ? guidedX : snapped.x === dx),
    showY: moveAxes.y && (constrained.diagonal ? guidedY : snapped.y === dy),
    snapResult,
    constraintChanged,
  }
}
