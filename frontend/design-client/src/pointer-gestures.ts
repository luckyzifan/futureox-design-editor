import { zoomAt, type CanvasCamera } from './canvas-camera'
import type { Point } from './model'

/** Time after the last stylus contact during which a finger contact is treated
 * as a resting palm instead of a drawing input. Long enough to cover the gap
 * between two pen strokes, short enough that a touch-only user who picks a
 * finger back up is not locked out. */
export const PEN_PRIORITY_WINDOW_MS = 800
/** Two fingers closer than this carry no usable scale; the gesture pans only. */
export const MIN_PINCH_DISTANCE_PX = 4

export type PointerKind = 'pen' | 'touch' | 'mouse' | 'other'

/** Mouse, pen and touch take different paths. Anything else (synthetic events
 * without pointerType) keeps the legacy behaviour: never pen priority, never a
 * pinch, so an unknown pointer cannot suppress drawing on any platform. */
export function pointerKind(pointerType: string | null | undefined): PointerKind {
  return pointerType === 'pen' ? 'pen' : pointerType === 'touch' ? 'touch' : pointerType === 'mouse' ? 'mouse' : 'other'
}

/** The most recent stylus activity, in the same clock as event.timeStamp. */
export class PenPriority {
  private lastPenAt: number | null = null
  constructor(readonly windowMs: number = PEN_PRIORITY_WINDOW_MS) {
    if (!Number.isFinite(windowMs) || windowMs < 0) throw new RangeError('invalid pen priority window')
  }
  /** Record a pen down/move/up. Non-pen pointers never move the window. */
  note(pointerType: string | null | undefined, time: number) {
    if (pointerKind(pointerType) !== 'pen' || !Number.isFinite(time)) return
    this.lastPenAt = time
  }
  /** True inside the suppression window. A timestamp that is not comparable to
   * the recorded one (zero or non-finite) still counts as active, so a platform
   * that omits timeStamp falls back to rejecting the palm, never to drawing. */
  active(time: number): boolean {
    if (this.lastPenAt === null) return false
    if (!Number.isFinite(time)) return true
    return Math.abs(time - this.lastPenAt) < this.windowMs
  }
  reset() {
    this.lastPenAt = null
  }
}

export type PointerDownDecision =
  | { action: 'ignore' }
  | { action: 'stroke' }
  | { action: 'pinch' }
  | { action: 'blocked'; reason: 'palm' | 'owner' }

/** Decide what a pointerdown means for the drawing surface.
 *
 * - mouse/other are ignored: the existing owner checks keep today's behaviour.
 * - a pen always reaches the stroke path; the caller retires a palm stroke or
 *   drag first, so a primary pen event is never blocked by touch state.
 * - two or more finger contacts can begin a viewport gesture after the pen
 *   lifts, including during the post-stroke suppression window.
 * - a single finger inside the pen window is a palm; outside it, a finger draws
 *   unless a gesture already owns the pointer. Touch-only drawing stays intact. */
export function decidePointerDown(input: {
  pointerType: string | null | undefined
  isPrimary: boolean
  /** A stroke or drag currently owns the pointer, before this event is handled. */
  hasOwner: boolean
  /** Finger contacts currently down, including this event. */
  touchCount: number
  penActive: boolean
  penContact?: boolean
}): PointerDownDecision {
  const kind = pointerKind(input.pointerType)
  if (kind === 'pen') return { action: 'stroke' }
  if (kind !== 'touch') return { action: 'ignore' }
  if (input.penContact) return { action: 'blocked', reason: 'palm' }
  // A second finger turns the contact into a pinch; extra fingers are ignored.
  if (input.touchCount >= 2) return { action: 'pinch' }
  if (input.penActive) return { action: 'blocked', reason: 'palm' }
  if (input.hasOwner) return { action: 'blocked', reason: 'owner' }
  return { action: 'stroke' }
}

type TouchContact = { pointerId: number; point: Point }

/** Active finger contacts in press order. Positions are viewport-local CSS
 * pixels. Only the first two contacts drive a gesture; the rest are tracked so
 * their release cannot be mistaken for a gesture end. */
export class TouchContacts {
  private readonly contacts = new Map<number, Point>()
  add(pointerId: number, point: Point): number {
    this.contacts.set(pointerId, { x: point.x, y: point.y })
    return this.contacts.size
  }
  move(pointerId: number, point: Point): boolean {
    if (!this.contacts.has(pointerId)) return false
    this.contacts.set(pointerId, { x: point.x, y: point.y })
    return true
  }
  remove(pointerId: number): boolean {
    return this.contacts.delete(pointerId)
  }
  has(pointerId: number): boolean {
    return this.contacts.has(pointerId)
  }
  count(): number {
    return this.contacts.size
  }
  /** Pointer IDs of the gesture pair, first two in press order. */
  ids(): readonly [number, number] | undefined {
    const entries = [...this.contacts.keys()]
    return entries.length >= 2 ? [entries[0], entries[1]] : undefined
  }
  /** Positions of the gesture pair, first two in press order. */
  pair(): TouchPair | undefined {
    const points: TouchContact[] = []
    for (const pointerId of this.contacts.keys()) {
      if (points.length === 2) break
      points.push({ pointerId, point: this.contacts.get(pointerId)! })
    }
    return points.length === 2
      ? [{ ...points[0].point }, { ...points[1].point }]
      : undefined
  }
  clear() {
    this.contacts.clear()
  }
}

/** Best-effort pointer capture for gesture contacts. A contact that already
 * ended is covered by the window-level release cleanup. */
export function capturePointerIds(host: Element | null | undefined, pointerIds: readonly number[]) {
  for (const pointerId of pointerIds) {
    try { host?.setPointerCapture(pointerId) }
    catch { continue }
  }
}

/** Two finger positions in press order. */
export type TouchPair = readonly [Point, Point]

export function pairCentroid(pair: TouchPair): Point {
  return { x: (pair[0].x + pair[1].x) / 2, y: (pair[0].y + pair[1].y) / 2 }
}

export function pairDistance(pair: TouchPair): number {
  return Math.hypot(pair[1].x - pair[0].x, pair[1].y - pair[0].y)
}

/** Camera for a two-finger gesture, integrated against the camera captured when
 * the pair went down. The pinch anchor is the midpoint of the fingers: the world
 * point under it stays under the moving midpoint, and the scale is the change in
 * finger separation. Reversing the gesture returns to the original camera
 * exactly, because nothing is accumulated frame over frame. */
export function pinchCamera(base: CanvasCamera, from: TouchPair, to: TouchPair): CanvasCamera {
  const centroid = pairCentroid(from)
  const target = pairCentroid(to)
  const scale = pairDistance(from) >= MIN_PINCH_DISTANCE_PX
    ? pairDistance(to) / pairDistance(from)
    : 1
  const zoomed = zoomAt(base, base.zoom * scale, centroid)
  const next = {
    zoom: zoomed.zoom,
    x: zoomed.x + (target.x - centroid.x),
    y: zoomed.y + (target.y - centroid.y),
  }
  return Object.values(next).every(Number.isFinite) ? next : { ...base }
}
