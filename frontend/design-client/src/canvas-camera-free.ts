/** Camera-free canvas shell (VITE_DESIGN_CANVAS_CAMERA_FREE=1
 * in trusted builds). Pure stores and predicates, no DOM or
 * React, so the contracts run in node. The shell stops re-rendering for
 * same-zoom pans and continuous wheel-zoom ticks inside the ratio budget; the
 * exact frame handoff in referenceOverlayCamera is untouched and every other
 * change (including discrete >=1.5x zoom jumps) still renders immediately. */
import type { PresentedFrame } from './kernel/Surface'

/** A pan may move the already rendered stage by at most this many CSS px before
 * the shell renders again. Stage content is culled with a 256 px margin, and
 * viewport-sized overlays are expanded by the same amount, so half of it keeps
 * every overlay covering the viewport between two renders. */
export const PAN_RERENDER_MARGIN_PX = 128

/** Continuous wheel-zoom ticks strictly inside (1/ratio, ratio) around the last
 * rendered zoom apply imperative SVG transforms without re-rendering React
 * until settle; discrete step/command jumps (e.g. 2x) re-render immediately. */
export const WHEEL_ZOOM_RERENDER_RATIO = 1.5

export function isZoomWithinCameraFreeBudget(renderedZoom: number, shownZoom: number, maxRatio = WHEEL_ZOOM_RERENDER_RATIO): boolean {
  if (!Number.isFinite(renderedZoom) || !Number.isFinite(shownZoom) || renderedZoom <= 0 || shownZoom <= 0) return false
  const ratio = shownZoom / renderedZoom
  return ratio > 1 / maxRatio && ratio < maxRatio
}

/** True when `next` differs from `previous` only by the x/y of its camera.
 * Every other published field, the zoom included, must keep its identity or
 * value: a frame that changes content, scope or precision is never folded. */
export function isPanOnlyFrameChange(previous: PresentedFrame | null, next: PresentedFrame | null): boolean {
  if (!previous || !next || previous === next || previous.view.zoom !== next.view.zoom) return false
  const before = previous as unknown as Record<string, unknown>
  const after = next as unknown as Record<string, unknown>
  const keys = Object.keys(after)
  if (keys.length !== Object.keys(before).length) return false
  return keys.every(key => key === 'view' ||
    (after[key] === before[key] && (after[key] !== undefined || Object.hasOwn(before, key))))
}

/** True when `next` differs from `previous` only by a camera pan or a bounded
 * continuous zoom tick (same identity on all content, scope, and precision fields). */
export function isCameraOnlyFrameChange(
  previous: PresentedFrame | null,
  next: PresentedFrame | null,
  maxZoomRatio = WHEEL_ZOOM_RERENDER_RATIO,
): boolean {
  if (!previous || !next || previous === next) return false
  if (previous.view.zoom !== next.view.zoom &&
      !isZoomWithinCameraFreeBudget(previous.view.zoom, next.view.zoom, maxZoomRatio)) return false
  const before = previous as unknown as Record<string, unknown>
  const after = next as unknown as Record<string, unknown>
  const keys = Object.keys(after)
  if (keys.length !== Object.keys(before).length) return false
  return keys.every(key => key === 'view' ||
    (after[key] === before[key] && (after[key] !== undefined || Object.hasOwn(before, key))))
}

type FrameSource = {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => { frame: PresentedFrame | null }
}

/** External store over a presented-frame signal. While `enabled` holds — the
 * camera-free shell is active and moves the stage itself — a frame that
 * differs from the published one only by a camera pan (or bounded wheel zoom
 * when `allowZoom` holds) keeps the published identity, so a subscriber does
 * not render for it. The first frame that changes anything else publishes the
 * latest frame. Inactive, every changed frame publishes. */
export class PanStableFrames {
  private published: { frame: PresentedFrame | null } = { frame: null }
  private seen: PresentedFrame | null = null
  private listeners = new Set<() => void>()
  constructor(
    private readonly source: FrameSource,
    private readonly enabled: () => boolean,
    private readonly allowZoom = false,
  ) {}
  private refresh(): boolean {
    const live = this.source.getSnapshot().frame
    if (live === this.seen) {
      // Leaving imperative presentation can happen between source signals.
      // Release a folded camera once, before the declarative shell reads it.
      if (live === this.published.frame || this.enabled()) return false
    } else {
      this.seen = live
      const folded = this.allowZoom
        ? isCameraOnlyFrameChange(this.published.frame, live)
        : isPanOnlyFrameChange(this.published.frame, live)
      if (this.enabled() && folded) return false
    }
    this.published = { frame: live }
    return true
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    const unsubscribe = this.source.subscribe(() => {
      if (this.refresh()) for (const fn of this.listeners) fn()
    })
    return () => { unsubscribe(); this.listeners.delete(listener) }
  }
  getSnapshot = () => {
    this.refresh()
    return this.published
  }
}

/** The transform a stage group is rendered with, plus a same-zoom pan. World
 * groups carry the rendered camera; screen-space groups only the pan. */
export function pannedGroupTransform(
  kind: 'world' | 'screen',
  rendered: { x: number; y: number; zoom: number },
  dx: number,
  dy: number,
): string {
  return kind === 'screen' ? `translate(${dx} ${dy})` : `translate(${rendered.x + dx} ${rendered.y + dy}) scale(${rendered.zoom})`
}

/** Exact imperative SVG group transform for pan or continuous wheel zoom. */
export function cameraGroupTransform(
  kind: 'world' | 'screen',
  rendered: { x: number; y: number; zoom: number },
  shown: { x: number; y: number; zoom: number },
  ox = 0,
  oy = 0,
): string {
  if (shown.zoom === rendered.zoom) {
    const dx = shown.x - rendered.x, dy = shown.y - rendered.y
    const camera = ox || oy
      ? { x: rendered.x + ox * rendered.zoom, y: rendered.y + oy * rendered.zoom, zoom: rendered.zoom }
      : rendered
    return pannedGroupTransform(kind, camera, dx, dy)
  }
  if (kind === 'world') {
    const tx = shown.x + ox * shown.zoom, ty = shown.y + oy * shown.zoom
    return `translate(${tx} ${ty}) scale(${shown.zoom})`
  }
  const ratio = shown.zoom / rendered.zoom
  const dx = shown.x - rendered.x * ratio
  const dy = shown.y - rendered.y * ratio
  return `translate(${dx} ${dy}) scale(${ratio})`
}

/** One same-zoom pan sample against the camera the shell last rendered.
 * Returns the exact stage translation, or `render` when the shell must render
 * instead: a zoom change, a non-finite camera, or a pan past the margin. */
export function panSample(
  rendered: { x: number; y: number; zoom: number },
  shown: { x: number; y: number; zoom: number },
  margin = PAN_RERENDER_MARGIN_PX,
): { kind: 'render' } | { kind: 'apply'; dx: number; dy: number } {
  const dx = shown.x - rendered.x, dy = shown.y - rendered.y
  if (![dx, dy, shown.zoom].every(Number.isFinite) || shown.zoom !== rendered.zoom ||
    Math.abs(dx) > margin || Math.abs(dy) > margin) return { kind: 'render' }
  return { kind: 'apply', dx, dy }
}

/** Pan + continuous wheel-zoom camera sample against the last rendered camera.
 * Keeps exact same-zoom behavior and folds continuous zoom ticks strictly
 * inside (1/WHEEL_ZOOM_RERENDER_RATIO, WHEEL_ZOOM_RERENDER_RATIO) while
 * triggering an immediate React render for discrete jumps or wide pans. */
export function cameraSample(
  rendered: { x: number; y: number; zoom: number },
  shown: { x: number; y: number; zoom: number },
  margin = PAN_RERENDER_MARGIN_PX,
  allowZoom = true,
): { kind: 'render' } | { kind: 'apply'; dx: number; dy: number; ratio: number } {
  if (![rendered.x, rendered.y, rendered.zoom, shown.x, shown.y, shown.zoom].every(Number.isFinite) ||
      rendered.zoom <= 0 || shown.zoom <= 0) return { kind: 'render' }
  if (shown.zoom === rendered.zoom) {
    const dx = shown.x - rendered.x, dy = shown.y - rendered.y
    if (Math.abs(dx) > margin || Math.abs(dy) > margin) return { kind: 'render' }
    return { kind: 'apply', dx, dy, ratio: 1 }
  }
  if (!allowZoom || !isZoomWithinCameraFreeBudget(rendered.zoom, shown.zoom)) return { kind: 'render' }
  const ratio = shown.zoom / rendered.zoom
  const dx = shown.x - rendered.x * ratio, dy = shown.y - rendered.y * ratio
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return { kind: 'render' }
  return { kind: 'apply', dx, dy, ratio }
}

// During native projection the SVG root already carries the delta from
// React's camera. Applying it to each world and screen group as well moves
// titles twice and invalidates their paint on every input.
type Pose = Parameters<typeof cameraGroupTransform>[2]
type StageOwner = { hasNativePose?(view: Pose): boolean }
const projections = new WeakMap<SVGSVGElement, StageOwner>()

/** Only the compositor that just projected this exact pose can defer work
 * for the shell. A stale transform, replacement stage or unmount is a miss. */
export function stageHasCamera(stage: SVGSVGElement | null, view: Pose) {
  return !!stage?.isConnected && projections.get(stage)?.hasNativePose?.(view) === true
}

type LiveCamera = { viewSnapshot(): Pose; isCommandView(view: Pose): boolean }

/** One selector per shell render. The pointer subscription still projects
 * every input. The first miss or zoom immediately returns the committed
 * camera to the renderer. Release installs a new, unfiltered selector. */
export function projectedPanSnapshot(editor: LiveCamera, stage: { current: SVGSVGElement | null }) {
  const anchor = editor.viewSnapshot()
  let preview: Pose | undefined
  return () => {
    const view = editor.viewSnapshot()
    if (view.zoom === anchor.zoom && view !== anchor && !editor.isCommandView(view) &&
        stageHasCamera(stage.current, view)) {
      // The first move must invalidate exact readiness. Only subsequent
      // poses on this same immutable layer can share that preview snapshot.
      return preview ??= view
    }
    preview = undefined
    return view
  }
}
const stageWriters = new WeakMap<SVGSVGElement, (active: boolean) => void>()

export function setStageProjection(stage: SVGSVGElement, owner: StageOwner, active: boolean) {
  const previous = projections.get(stage)
  if (active) {
    if (previous === owner) return true
    projections.set(stage,owner)
    if (!previous) stageWriters.get(stage)?.(true)
  } else if (previous) {
    if (previous !== owner) return false
    projections.delete(stage)
    stageWriters.get(stage)?.(false)
  }
  return true
}

/** One group lookup per mounted stage generation, even for a 120 Hz input
 * burst. The observer ignores our own transform writes. Drain queued records
 * as well as callback invalidations before using a group's cached origin. */
export function cameraStageWriter() {
  let owner: SVGSVGElement | null = null
  let observer: MutationObserver | undefined
  let groups: { el: SVGGElement; space: 'screen' | 'world'; x: number; y: number }[] | undefined
  let latest: {rendered: Parameters<typeof cameraGroupTransform>[1]; shown: Parameters<typeof cameraGroupTransform>[2]} | undefined
  const invalidate = () => { groups = undefined }
  function handoff(active: boolean) {
    if (!owner || !latest) return
    const {rendered,shown} = latest
    // A simultaneous React render can already have replaced the camera.
    // A detached writer may never overwrite that new geometry.
    const style = owner.style
    if (parseFloat(style.getPropertyValue('--canvas-chrome-x')) !== rendered.x ||
        parseFloat(style.getPropertyValue('--canvas-chrome-y')) !== rendered.y ||
        Number(style.getPropertyValue('--canvas-chrome-zoom')) !== rendered.zoom) return
    write(owner,rendered,active ? rendered : shown)
  }
  function dispose() {
    observer?.disconnect()
    observer = undefined
    if (owner && stageWriters.get(owner) === handoff) stageWriters.delete(owner)
    latest = undefined
    owner = null
    invalidate()
  }
  function apply(stage: SVGSVGElement | null, rendered: Parameters<typeof cameraGroupTransform>[1],
    shown: Parameters<typeof cameraGroupTransform>[2]) {
    if (stage !== owner) {
      dispose()
      owner = stage
      if (stage && import.meta.env?.VITE_DESIGN_SHARED_MOTION === '1') stageWriters.set(stage,handoff)
      const Observer = stage?.ownerDocument.defaultView?.MutationObserver
      if (stage && Observer) {
        observer = new Observer(invalidate)
        observer.observe(stage, { childList: true, subtree: true, attributes: true,
          attributeFilter: ['data-canvas-camera-pan','data-canvas-pan-ox','data-canvas-pan-oy'] })
      }
    }
    if (!stage) return
    if (import.meta.env?.VITE_DESIGN_SHARED_MOTION === '1') {
      latest = { rendered, shown }
      if (projections.has(stage)) return
    }
    write(stage,rendered,shown)
  }
  function write(stage: SVGSVGElement, rendered: Parameters<typeof cameraGroupTransform>[1],
    shown: Parameters<typeof cameraGroupTransform>[2]) {
    if (!observer || observer.takeRecords().length) invalidate()
    groups ??= Array.from(stage.querySelectorAll<SVGGElement>('[data-canvas-camera-pan]'), el => ({
      el, space: el.dataset.canvasCameraPan === 'screen' ? 'screen' as const : 'world' as const,
      x: Number(el.dataset.canvasPanOx || 0), y: Number(el.dataset.canvasPanOy || 0),
    }))
    for (const {el,space,x,y} of groups)
      el.setAttribute('transform', cameraGroupTransform(space, rendered, shown, x, y))
  }
  return { apply, dispose }
}
