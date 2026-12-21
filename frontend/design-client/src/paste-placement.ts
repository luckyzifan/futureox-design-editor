import type { Bounds } from './model'

export type PastePlacementInput = {
  centerBox?: Bounds
  replace: boolean
  targetBounds: Bounds | null
  outsideX: boolean
  outsideY: boolean
  localBounds: Bounds
  box: { width: number; height: number }
}

/** Resolve the parent-local offset after pasted roots were initially placed.
 * Replace aligns to the replaced target's top-left. Ordinary paste into a
 * selected container centers an overflowing axis unless the copy was authored
 * outside its own source parent (outsideX/outsideY). */
export function pastePlacementOffset(input: PastePlacementInput): { dx: number; dy: number } {
  const { centerBox, replace, targetBounds, outsideX, outsideY, localBounds, box } = input
  if (centerBox) {
    return {
      dx: centerBox.x + (centerBox.width - localBounds.width) / 2 - localBounds.x,
      dy: centerBox.y + (centerBox.height - localBounds.height) / 2 - localBounds.y,
    }
  }
  if (replace) {
    return {
      dx: targetBounds ? targetBounds.x - localBounds.x : 0,
      dy: targetBounds ? targetBounds.y - localBounds.y : 0,
    }
  }
  return {
    dx: !outsideX && (localBounds.x < 0 || localBounds.x + localBounds.width > box.width)
      ? (box.width - localBounds.width) / 2 - localBounds.x : 0,
    dy: !outsideY && (localBounds.y < 0 || localBounds.y + localBounds.height > box.height)
      ? (box.height - localBounds.height) / 2 - localBounds.y : 0,
  }
}
