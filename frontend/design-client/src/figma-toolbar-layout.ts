/** Distance from the shell bottom that keeps the status capsule above a
 * bottom-center tool pill. The pill's own width and height stay content-sized;
 * this only reports the capsule offset from the pill that was actually rendered. */
export function figmaStatusClearance(bottomPx: number, heightPx: number, gap = 8): number {
  if (!Number.isFinite(bottomPx) || !Number.isFinite(heightPx) || heightPx <= 0 || bottomPx < 0) return 0
  return Math.ceil(bottomPx + heightPx + gap)
}

/** Height of a bottom chrome band (the animation timeline) that sits under
 * the canvas. The status toast is positioned from the shell, so this height
 * has to be added or the toast stays on top of that band. */
export function editorBottomChrome(heightPx: number): number {
  if (!Number.isFinite(heightPx) || heightPx <= 0.5) return 0
  return Math.ceil(heightPx)
}

export type LayoutBox = { left: number; top: number; right: number; bottom: number; width: number; height: number }

/** CSS `right`/`bottom` for the floating zoom capsule, relative to the
 * bottom-center tool pill. Floating view tools can attach above the pill;
 * keep the corner available for other chrome or when space is constrained. */
export function figmaViewCapsuleOffset(
  canvas: LayoutBox,
  toolbar: LayoutBox,
  capsule: { width: number; height: number },
  margin = 16,
  gap = 16,
  rightReserve = 0,
  placement: 'corner' | 'above' = 'corner',
): { right: number; bottom: number } | null {
  const values = [canvas.left, canvas.top, canvas.right, canvas.bottom, canvas.width, canvas.height,
    toolbar.left, toolbar.top, toolbar.right, toolbar.bottom, toolbar.width, toolbar.height,
    capsule.width, capsule.height, margin, gap, rightReserve]
  if (values.some(value => !Number.isFinite(value)) || canvas.width < 64 || canvas.height < 64
    || toolbar.width <= 0 || toolbar.height <= 0 || capsule.width <= 0 || capsule.height <= 0
    || margin < 0 || gap < 0 || rightReserve < 0) return null
  const toolLeft = toolbar.left - canvas.left
  const toolRight = toolbar.right - canvas.left
  const toolTop = toolbar.top - canvas.top
  const toolBottom = toolbar.bottom - canvas.top
  const rightEdge = canvas.width - Math.max(margin, rightReserve)
  let capsuleRight = rightEdge
  let capsuleBottom = canvas.height - margin
  const overlaps = (right: number, bottom: number) => {
    const left = right - capsule.width
    const top = bottom - capsule.height
    return left < toolRight + gap && right > toolLeft - gap && top < toolBottom + gap && bottom > toolTop - gap
  }
  if (placement === 'above' && toolTop - gap >= capsule.height + margin) {
    const right = Math.min(toolRight, rightEdge)
    if (right >= margin + capsule.width && right > toolLeft) {
      capsuleRight = right
      capsuleBottom = toolTop - gap
    }
  }
  if (overlaps(capsuleRight, capsuleBottom)) {
    const lifted = toolTop - gap
    if (lifted >= capsule.height + margin) capsuleBottom = lifted
    else {
      const beside = toolRight + gap + capsule.width
      if (beside <= rightEdge) capsuleRight = beside
      else {
        const leftPark = toolLeft - gap
        if (leftPark >= capsule.width + margin) capsuleRight = leftPark
        else return null
      }
    }
  }
  if (overlaps(capsuleRight, capsuleBottom)) return null
  if (capsuleRight < capsule.width || capsuleBottom < capsule.height) return null
  return {
    right: Math.round(toolRight - capsuleRight),
    bottom: Math.round(toolBottom - capsuleBottom),
  }
}

export function figmaKernelStatusBottom(
  canvas: LayoutBox,
  statusWidth: number,
  obstacles: ReadonlyArray<{ left: number; right: number; top: number; bottom: number }>,
  baseBottom = 78,
  statusRight = 14,
  gap = 8,
): number {
  if (!Number.isFinite(canvas.left) || !Number.isFinite(canvas.right) || !Number.isFinite(canvas.bottom) || canvas.width <= 0) {
    return baseBottom
  }
  const width = Number.isFinite(statusWidth) && statusWidth > 0 ? statusWidth : 180
  const statusLeft = canvas.right - statusRight - width
  const statusRightEdge = canvas.right - statusRight
  let bottom = baseBottom
  for (const box of obstacles) {
    if (!Number.isFinite(box.left) || !Number.isFinite(box.right) || !Number.isFinite(box.top) || !Number.isFinite(box.bottom)) continue
    if (box.right - box.left <= 0 || box.bottom - box.top <= 0) continue
    if (box.right + gap <= statusLeft || box.left - gap >= statusRightEdge) continue
    const needed = Math.ceil(canvas.bottom - box.top + gap)
    if (needed > bottom) bottom = needed
  }
  return bottom
}

/** Top edge of the floating bottom chrome a fixed inspector popover must not
 * cover. The zoom/view cluster sits above the tool pill, so the lowest top of
 * the measured boxes wins. No measurable control (Sketch, collapsed chrome)
 * falls back to the viewport bottom. */
export function floatingChromeTop(viewportHeight: number, boxes: readonly LayoutBox[]): number {
  if (!Number.isFinite(viewportHeight)) return 0
  let top = viewportHeight
  for (const box of boxes) {
    const values = [box.left, box.top, box.right, box.bottom, box.width, box.height]
    if (values.some(value => !Number.isFinite(value)) || box.width <= 0 || box.height <= 0) continue
    top = Math.min(top, box.top)
  }
  return top
}

/** Fixed inspector popovers open beside their trigger and grow downward. Keep
 * them on screen and above the rendered bottom chrome, shrinking the scroll
 * body instead of letting the panel cover the toolbar or zoom capsule (#2958). */
export function placeInspectorPopover({ trigger, panel, viewport, chromeTop, margin = 8 }: {
  trigger: { left: number; top: number }
  panel: { width: number; height: number }
  viewport: { width: number; height: number }
  chromeTop: number
  margin?: number
}): { left: number; top: number; maxHeight: number } {
  const safeMargin = Number.isFinite(margin) && margin >= 0 ? margin : 8
  const viewWidth = Number.isFinite(viewport.width) ? Math.max(0, viewport.width) : 0
  const viewHeight = Number.isFinite(viewport.height) ? Math.max(0, viewport.height) : 0
  const width = Math.max(0, Math.min(panel.width || 0, Math.max(0, viewWidth - safeMargin * 2)))
  const left = Math.max(safeMargin, Math.min(trigger.left - width - safeMargin, viewWidth - width - safeMargin))
  const bottomLimit = Math.max(safeMargin, Math.min(viewHeight - safeMargin, Number.isFinite(chromeTop) ? chromeTop - safeMargin : viewHeight - safeMargin))
  const maxHeight = Math.max(0, bottomLimit - safeMargin)
  const height = Math.min(Math.max(0, panel.height || 0), maxHeight)
  const top = Math.max(safeMargin, Math.min(trigger.top, bottomLimit - height))
  return { left, top, maxHeight }
}
