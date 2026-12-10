import type { InteractionPoseFeedback } from './kernel/interaction-layers'
import type { Matrix } from './model'

export type FeedbackView = { x: number; y: number; zoom: number }

/** Convert a world-space delta transform M into screen CSS space via V * M * V^-1,
 * where V(p) = zoom * p + (view.x, view.y). Exact in float64. */
export function worldFeedbackToScreenTransform(
  offset: InteractionPoseFeedback,
  matrix: Matrix | undefined,
  view: FeedbackView,
): string {
  const { x: vx, y: vy, zoom } = view
  if (!matrix) return `translate(${offset.x * zoom}px,${offset.y * zoom}px)`
  const [a, b, c, d, e, f] = matrix
  const screenMatrix: Matrix = [
    a,
    b,
    c,
    d,
    zoom * e + vx - a * vx - c * vy,
    zoom * f + vy - b * vx - d * vy,
  ]
  return `matrix(${screenMatrix.join(',')})`
}

function screenChromeView(element: SVGElement, fallback?: FeedbackView): FeedbackView | null {
  const container = typeof element.closest === 'function' ? element.closest('.selection-screen-chrome') : null
  if (!container) return null
  const vx = Number(container.getAttribute('data-view-x'))
  const vy = Number(container.getAttribute('data-view-y'))
  const vz = Number(container.getAttribute('data-view-zoom'))
  if (Number.isFinite(vx) && Number.isFinite(vy) && Number.isFinite(vz) && vz > 0) {
    return { x: vx, y: vy, zoom: vz }
  }
  return fallback && Number.isFinite(fallback.x) && Number.isFinite(fallback.y) && fallback.zoom > 0 ? fallback : null
}

/** Feedback lives in world-coordinate SVG groups at zoom <= 16 and screen-space
 * chrome groups at zoom > 16. Titles get a translation wrapper so moving them
 * never overwrites their authored matrix transform. */
export function moveCanvasFeedback(host: ParentNode, ids: readonly string[], offset: InteractionPoseFeedback,
  originals: Map<SVGElement, string>, view?: FeedbackView) {
  const moving = new Set(ids)
  const rotation = offset.rotationFromStart && host.querySelector('[data-selection-held="texture"]')
    ? offset.rotationFromStart : undefined
  for (const element of host.querySelectorAll<SVGElement>(
    '[data-testid="canvas-selection-outline"],[data-testid="canvas-selection-member"],[data-testid="canvas-selection-size"],[data-testid="canvas-selection-name"],[data-testid^="resize-"],[data-selection-resize-inset],[data-testid^="rotate-"],[data-testid="rotation-origin"],[data-testid^="corner-radius-"],[data-testid^="shape-"],[data-testid="material-handles"],[data-frame-title-owner]',
  )) {
    const owner = element.getAttribute('data-frame-title-owner')
    if (owner && !moving.has(owner)) continue
    const testId = rotation ? element.getAttribute('data-testid') : null
    const isInset = rotation && element.getAttribute('data-selection-resize-inset') !== null
    // Held outlines and handles still use the pointer-down geometry. Labels
    // and other live chrome use the authored pose's relative transform.
    const matrix = rotation && (testId === 'canvas-selection-outline' || testId === 'canvas-selection-member' ||
      testId?.startsWith('resize-') || isInset || testId?.startsWith('rotate-')) ? rotation : offset.matrix
    if (!originals.has(element)) originals.set(element, element.style.transform)
    const screenView = screenChromeView(element, view)
    element.style.transform = screenView
      ? worldFeedbackToScreenTransform(offset, matrix, screenView)
      : matrix ? `matrix(${matrix.join(',')})` : `translate(${offset.x}px,${offset.y}px)`
  }
}

export function concealCanvasFeedback(host: ParentNode, ids: readonly string[], originals: Map<SVGElement, string>) {
  const moving = new Set(ids)
  for (const element of host.querySelectorAll<SVGElement>(
    '[data-testid="canvas-selection-outline"],[data-testid="canvas-selection-member"],[data-testid="canvas-selection-size"],[data-testid="canvas-selection-name"],[data-testid^="resize-"],[data-selection-resize-inset],[data-testid^="rotate-"],[data-testid="rotation-origin"],[data-testid^="corner-radius-"],[data-testid^="shape-"],[data-testid="material-handles"],[data-frame-title-owner]',
  )) {
    const owner = element.getAttribute('data-frame-title-owner')
    if (owner && !moving.has(owner)) continue
    if (!originals.has(element)) originals.set(element, element.style.visibility)
    element.style.visibility = 'hidden'
  }
}

export function restoreCanvasFeedbackVisibility(originals: Map<SVGElement, string>) {
  for (const [element, visibility] of originals) element.style.visibility = visibility
  originals.clear()
}
