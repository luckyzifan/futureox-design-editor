/** Camera-free canvas shell (strict opt-in VITE_DESIGN_CANVAS_CAMERA_FREE).
 * Pure stores and predicates, no DOM or React, so the contracts run in node.
 * The shell stops re-rendering for a same-zoom pan; the exact frame handoff in
 * referenceOverlayCamera is untouched and every other change still renders. */
import type { PresentedFrame } from './kernel/Surface'

/** A pan may move the already rendered stage by at most this many CSS px before
 * the shell renders again. Stage content is culled with a 256 px margin, and
 * viewport-sized overlays are expanded by the same amount, so half of it keeps
 * every overlay covering the viewport between two renders. */
export const PAN_RERENDER_MARGIN_PX = 128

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

type FrameSource = {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => { frame: PresentedFrame | null }
}

/** External store over a presented-frame signal. While `enabled` holds — the
 * camera-free shell is active and moves the stage itself — a frame that
 * differs from the published one only by a same-zoom pan keeps the published
 * identity, so a subscriber does not render for it. The first frame that
 * changes anything else publishes the latest frame. Inactive, every changed
 * frame publishes: the legacy shell needs the pan frame to move the stage. */
export class PanStableFrames {
  private published: { frame: PresentedFrame | null } = { frame: null }
  private seen: PresentedFrame | null = null
  private listeners = new Set<() => void>()
  constructor(private readonly source: FrameSource, private readonly enabled: () => boolean) {}
  private refresh(): boolean {
    const live = this.source.getSnapshot().frame
    if (live === this.seen) {
      // Leaving imperative presentation can happen between source signals.
      // Release a folded pan once, before the declarative shell reads it.
      if (live === this.published.frame || this.enabled()) return false
    } else {
      this.seen = live
      if (this.enabled() && isPanOnlyFrameChange(this.published.frame, live)) return false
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
