import type { InteractionPoseFeedback } from './kernel/interaction-layers'

/** Compute the CSS transform string for an overlay element. Elements inside
 * `.selection-screen-chrome` (`zoom > 16`) live in pre-projected CSS screen
 * pixels rather than world coordinates, so world translations/matrices are
 * conjugated by the screen camera `S(p) = (p.x * z + vx, p.y * z + vy)`.
 * Elements inside a large-coordinate rebased `<g>` (`data-canvas-pan-ox/oy`)
 * live in shifted world space `p' = p - o`, so world matrices are conjugated
 * by `T(-o) * M * T(o)` (#6749). */
export function feedbackTransformForElement(
  element: Element,
  offset: { x: number; y: number },
  matrix?: readonly [number, number, number, number, number, number],
  screenProjected = false,
): string {
  const screenGroup = typeof element.closest === 'function'
    ? element.closest<SVGElement>('.selection-screen-chrome')
    : null
  if (screenGroup) {
    const z = Number(screenGroup.getAttribute('data-screen-zoom'))
    const vx = Number(screenGroup.getAttribute('data-screen-vx'))
    const vy = Number(screenGroup.getAttribute('data-screen-vy'))
    if (z > 0 && Number.isFinite(z) && Number.isFinite(vx) && Number.isFinite(vy)) {
      if (matrix) {
        // `screenMatrix` is already conjugated by screenWarp(view, delta)
        // into screen pixels. Conjugating it again multiplied translations by
        // zoom at >1600% and threw the selection chrome off-canvas.
        if (screenProjected || ('screenMatrix' in offset && offset.screenMatrix === matrix)) return `matrix(${matrix.join(',')})`
        const [a, b, c, d, tx, ty] = matrix
        const sx = vx * (1 - a) - vy * c + tx * z
        const sy = vy * (1 - d) - vx * b + ty * z
        return `matrix(${a},${b},${c},${d},${sx},${sy})`
      }
      return `translate(${offset.x * z}px,${offset.y * z}px)`
    }
  }
  const rebasedGroup = matrix && typeof element.closest === 'function'
    ? element.closest<SVGElement>('[data-canvas-pan-ox],[data-canvas-pan-oy]')
    : null
  if (rebasedGroup && matrix) {
    const ox = Number(rebasedGroup.getAttribute('data-canvas-pan-ox') || 0)
    const oy = Number(rebasedGroup.getAttribute('data-canvas-pan-oy') || 0)
    if ((ox || oy) && Number.isFinite(ox) && Number.isFinite(oy)) {
      const [a, b, c, d, tx, ty] = matrix
      const rx = tx + (a - 1) * ox + c * oy
      const ry = ty + b * ox + (d - 1) * oy
      return `matrix(${a},${b},${c},${d},${rx},${ry})`
    }
  }
  return matrix ? `matrix(${matrix.join(',')})` : `translate(${offset.x}px,${offset.y}px)`
}

const SELECTION_FEEDBACK_SELECTOR =
  '[data-testid="canvas-selection-outline"],[data-testid="canvas-selection-member"],[data-testid="canvas-selection-size"],[data-testid="canvas-selection-name"],[data-testid^="resize-"],[data-selection-resize-inset],[data-testid^="rotate-"],[data-testid="rotation-origin"],[data-testid^="corner-radius-"],[data-testid^="shape-"],[data-testid="material-handles"]'
const ALL_FEEDBACK_SELECTOR = `${SELECTION_FEEDBACK_SELECTOR},[data-frame-title-owner]`

/** Matches both a moving frame/section itself and any nested frame/section
 * descendant whose title or dashed outline lives inside the moving subtree. */
export function frameTitleOwnerMatches(element: Element, moving: ReadonlySet<string>): boolean {
  const owner = element.getAttribute('data-frame-title-owner')
  if (!owner) return false
  if (moving.has(owner)) return true
  const ancestors = element.getAttribute('data-frame-title-ancestors')
  if (!ancestors) return false
  for (const id of ancestors.split(' ')) {
    if (id && moving.has(id)) return true
  }
  return false
}

/** Feedback lives in world-coordinate SVG groups (or `.selection-screen-chrome`
 * at `zoom > 16`). Titles get a translation wrapper so moving them never
 * overwrites their authored matrix transform. */
export function moveCanvasFeedback(host: ParentNode, ids: readonly string[], offset: InteractionPoseFeedback,
  originals: Map<SVGElement, string>) {
  const moving = new Set(ids)
  const rotation = offset.rotationFromStart && host.querySelector('[data-selection-held="texture"]')
    ? offset.rotationFromStart : undefined
  for (const element of host.querySelectorAll<SVGElement>(ALL_FEEDBACK_SELECTOR)) {
    const owner = element.getAttribute('data-frame-title-owner')
    if (owner && !frameTitleOwnerMatches(element, moving)) continue
    const testId = rotation ? element.getAttribute('data-testid') : null
    const isInset = rotation && element.getAttribute('data-selection-resize-inset') !== null
    // Held outlines and handles still use the pointer-down geometry. Labels
    // and other live chrome use the authored pose's relative transform.
    const inScreenChrome = !!element.closest?.('.selection-screen-chrome')
    const matrix = inScreenChrome && offset.screenMatrix
      ? offset.screenMatrix
      : rotation && (testId === 'canvas-selection-outline' || testId === 'canvas-selection-member' ||
        testId?.startsWith('resize-') || isInset || testId?.startsWith('rotate-')) ? rotation : offset.matrix
    if (!originals.has(element)) originals.set(element, element.style.transform)
    element.style.transform = feedbackTransformForElement(element, offset, matrix, matrix === offset.screenMatrix && inScreenChrome)
  }
}

/** Translate or transform frame/section title wrappers (including Sketch
 * dashed section outlines and nested child sections) in lockstep with bitmap
 * drag previews that skip live document updates. */
export function moveFrameTitleFeedback(
  host: ParentNode,
  ids: readonly string[],
  offset: InteractionPoseFeedback,
  originals: Map<SVGElement, string>,
) {
  const moving = new Set(ids)
  for (const element of host.querySelectorAll<SVGElement>('[data-frame-title-owner]')) {
    if (!frameTitleOwnerMatches(element, moving)) continue
    if (!originals.has(element)) originals.set(element, element.style.transform)
    element.style.transform = feedbackTransformForElement(element, offset, offset.matrix)
  }
}

export function restoreCanvasFeedbackTransforms(originals: Map<SVGElement, string>) {
  for (const [element, transform] of originals) element.style.transform = transform
  originals.clear()
}

export function concealCanvasFeedback(
  host: ParentNode,
  ids: readonly string[],
  originals: Map<SVGElement, string>,
  options?: { preserveFrameTitles?: boolean },
) {
  const moving = new Set(ids)
  const selector = options?.preserveFrameTitles ? SELECTION_FEEDBACK_SELECTOR : ALL_FEEDBACK_SELECTOR
  for (const element of host.querySelectorAll<SVGElement>(selector)) {
    const owner = element.getAttribute('data-frame-title-owner')
    if (owner && !frameTitleOwnerMatches(element, moving)) continue
    if (!originals.has(element)) originals.set(element, element.style.visibility)
    element.style.visibility = 'hidden'
  }
}

export function restoreCanvasFeedbackVisibility(originals: Map<SVGElement, string>) {
  for (const [element, visibility] of originals) element.style.visibility = visibility
  originals.clear()
}
