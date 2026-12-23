import type { Bounds } from './model'

export type PastePlacementInput = {
  centerBox?: Bounds
  replace: boolean
  targetBounds: Bounds | null
  outsideX: boolean
  outsideY: boolean
  localBounds: Bounds
  box: { width: number; height: number }
  /** Positive paste step already applied to localBounds on each axis. */
  step?: number
}

/** Resolve the parent-local offset after pasted roots were initially placed.
 * Replace aligns to the replaced target's top-left. Ordinary paste into a
 * selected container centers an overflowing axis unless the copy was authored
 * outside its own source parent (outsideX/outsideY). A layer already inside
 * the destination bounds keeps its original position when the paste step
 * would push it over the edge, instead of jumping backwards to center. */
export function pastePlacementOffset(input: PastePlacementInput): { dx: number; dy: number } {
  const { centerBox, replace, targetBounds, outsideX, outsideY, localBounds, box, step = 0 } = input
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
  const axis = (begin: number, size: number, boxSize: number, outside: boolean) => {
    if (outside || !(begin < 0 || begin + size > boxSize)) return 0
    if (step > 0) {
      const original = begin - step
      if (original >= 0 && original + size <= boxSize) return -step
    }
    return (boxSize - size) / 2 - begin
  }
  return {
    dx: axis(localBounds.x, localBounds.width, box.width, outsideX),
    dy: axis(localBounds.y, localBounds.height, box.height, outsideY),
  }
}
