/** Shared Sketch layout metrics for ruler placement, guide delete bands and
 * camera reveal margins. The canvas surface is inverse-zoomed against the
 * shell's interface scale, so physical pixel offsets must include it. */
export const SKETCH_TOOLBAR_HEIGHT = 52
export const SKETCH_RULER_SIZE = 20
export const SKETCH_FRAME_TITLE_HEIGHT = 24
export const SKETCH_CANVAS_EDGE_MARGIN = 48

export function sketchToolbarBottom(interfaceScale = 1, statusOffset = 0): number {
  return SKETCH_TOOLBAR_HEIGHT * interfaceScale + Math.max(0, statusOffset)
}

/** Physical top margin that keeps a revealed frame title below the floating
 * toolbar, the horizontal ruler and the frame title band. */
export function sketchRevealTopMargin(interfaceScale = 1, statusOffset = 0): number {
  return Math.max(
    SKETCH_CANVAS_EDGE_MARGIN,
    sketchToolbarBottom(interfaceScale, statusOffset) + SKETCH_RULER_SIZE + SKETCH_FRAME_TITLE_HEIGHT,
  )
}

/** Height of the source-document status card over the Sketch canvas, in the
 * canvas surface's physical pixel coordinates. */
export function sketchStatusOffset(host: HTMLElement | null | undefined): number {
  if (!host) return 0
  const workspace = host.closest<HTMLElement>('.canvas-workspace')
  const status = workspace?.querySelector<HTMLElement>('.source-canvas-status')
  if (!status) return 0
  const hostRect = host.getBoundingClientRect()
  const statusRect = status.getBoundingClientRect()
  const bottom = statusRect.bottom - hostRect.top
  return Number.isFinite(bottom) && bottom > 0 ? bottom : 0
}

/** Resolve the actual horizontal ruler inset in CSS pixels. Prefer the rendered
 * ruler element so dynamic CSS `calc()` values and status offsets never get
 * parsed with `parseFloat` as `NaN` and replaced by a stale 52px default. */
export function sketchRulerInsetPx(host: HTMLElement | null | undefined, interfaceScale = 1): number {
  if (host) {
    const ruler = host.querySelector<HTMLElement>('.canvas-ruler.horizontal')
    if (ruler) {
      const hostRect = host.getBoundingClientRect()
      const rulerRect = ruler.getBoundingClientRect()
      const measured = rulerRect.top - hostRect.top
      if (Number.isFinite(measured) && measured >= 0) return measured
    }
    const raw = getComputedStyle(host).getPropertyValue('--sketch-ruler-inset').trim()
    if (raw && !raw.includes('calc(')) {
      const numeric = Number.parseFloat(raw)
      if (Number.isFinite(numeric)) return numeric
    }
  }
  return sketchToolbarBottom(interfaceScale, sketchStatusOffset(host))
}
