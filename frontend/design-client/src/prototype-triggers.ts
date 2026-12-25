/** Pointer, keyboard and maintained-trigger policy for the prototype player.
 * One-shot enter/leave and mouse down/up stay independent of while-hovering
 * and while-pressing, including the action that runs when the hold ends. */
export const PROTOTYPE_TRIGGER_SCHEMA = 37
export const PROTOTYPE_TRIGGERS = [
  'click', 'hover', 'leave', 'after-delay', 'drag', 'key', 'mouse-down', 'mouse-up', 'while-hovering', 'while-pressing', 'on-media-hit', 'on-media-end',
] as const
export type PrototypeTrigger = (typeof PROTOTYPE_TRIGGERS)[number]
const EXTENDED = new Set<string>(['drag', 'key', 'mouse-down', 'mouse-up', 'while-hovering', 'while-pressing', 'on-media-hit', 'on-media-end'])
const NAMED_KEYS = new Set(['Enter', 'Space', 'Escape', 'Tab', 'Backspace', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])
export const DRAG_THRESHOLD_PX = 4

export function isPrototypeTrigger(value: unknown): value is PrototypeTrigger {
  return typeof value === 'string' && (PROTOTYPE_TRIGGERS as readonly string[]).includes(value)
}
export function hasExtendedPrototypeTriggers(doc: {
  prototype?: { interactions?: Record<string, Array<{ trigger?: unknown; key?: unknown; endActions?: unknown }>> }
}): boolean {
  return Object.values(doc.prototype?.interactions || {}).some(events => events?.some(event =>
    EXTENDED.has(String(event?.trigger)) || event?.key !== undefined ||
    (Array.isArray(event?.endActions) && event.endActions.length > 0)))
}
/** Canonical key stored on a `key` interaction. Undefined means the event is not a prototype key. */
export function normalizePrototypeKey(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return
  if (value === ' ') return 'Space'
  if (value.length === 1 && /[a-z]/i.test(value)) return value.toUpperCase()
  if (value.length === 1 && /[0-9]/.test(value)) return value
  if (NAMED_KEYS.has(value)) return value
  const pad = /^Gamepad:(\d{1,2})$/.exec(value)
  if (!pad) return
  const button = Number(pad[1])
  if (!Number.isInteger(button) || button > 16 || String(button) !== pad[1]) return
  return `Gamepad:${button}`
}
/** The recorder owns only ordinary supported prototype keys. Navigation and
 * document shortcuts must not overwrite the stored trigger key. */
export function prototypeRecordedKey(event: Pick<KeyboardEvent,'key'|'metaKey'|'ctrlKey'|'altKey'|'isComposing'>): string | undefined {
  if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.key === 'Tab' || event.key === 'Escape') return
  const key = normalizePrototypeKey(event.key)
  return key && !key.startsWith('Gamepad:') ? key : undefined
}

export function interactionMatches(
  event: { trigger: string; key?: string },
  trigger: string,
  key: string | undefined,
  selected: boolean,
): boolean {
  if (event.trigger !== trigger) return false
  if (trigger !== 'key' || selected) return true
  const expected = normalizePrototypeKey(key)
  return !!expected && normalizePrototypeKey(event.key) === expected
}

export type PrototypeGesture = { id: string; x: number; y: number; dragged: boolean }
export type PrototypePointerEvent =
  | { type: 'enter' | 'leave' | 'up' | 'click'; id: string }
  | { type: 'cancel'; id: string }
  | { type: 'down' | 'move'; id: string; x: number; y: number }
export type PrototypeCue = { id: string; trigger: PrototypeTrigger; phase: 'run' | 'end' }

/** Translate one pointer event into trigger cues. A drag swallows the following click. */
export function applyPrototypePointer(
  gesture: PrototypeGesture | null,
  suppressClick: boolean,
  event: PrototypePointerEvent,
): { gesture: PrototypeGesture | null; suppressClick: boolean; cues: PrototypeCue[] } {
  const run = (trigger: PrototypeTrigger): PrototypeCue => ({ id: event.id, trigger, phase: 'run' })
  const end = (trigger: PrototypeTrigger): PrototypeCue => ({ id: event.id, trigger, phase: 'end' })
  switch (event.type) {
    case 'enter':
      return { gesture, suppressClick, cues: [run('hover'), run('while-hovering')] }
    case 'leave':
      return { gesture, suppressClick, cues: [run('leave'), end('while-hovering')] }
    case 'down':
      return {
        gesture: { id: event.id, x: event.x, y: event.y, dragged: false },
        suppressClick: false,
        cues: [run('mouse-down'), run('while-pressing')],
      }
    case 'move': {
      if (!gesture || gesture.id !== event.id || gesture.dragged) return { gesture, suppressClick, cues: [] }
      if (Math.hypot(event.x - gesture.x, event.y - gesture.y) < DRAG_THRESHOLD_PX)
        return { gesture, suppressClick, cues: [] }
      return { gesture: { ...gesture, dragged: true }, suppressClick, cues: [run('drag')] }
    }
    case 'up':
      return {
        gesture: null,
        suppressClick: gesture?.id === event.id && gesture.dragged ? true : suppressClick,
        cues: [run('mouse-up'), end('while-pressing')],
      }
    case 'cancel':
      return {
        gesture: null,
        suppressClick: true,
        cues: [run('mouse-up'), end('while-pressing')],
      }
    case 'click':
      if (suppressClick) return { gesture, suppressClick: false, cues: [] }
      return { gesture, suppressClick, cues: [run('click')] }
  }
}

export const DRAG_SCRUB_COMMIT_PROGRESS = 0.35
export const DRAG_SCRUB_COMMIT_VELOCITY_PX_PER_MS = 0.45

export type DragScrubAxis = 'x' | 'y' | 'free'

export function resolveDragScrubAxis(
  transitionStyle?: string,
  frameDelta?: readonly [number, number],
): { axis: DragScrubAxis; sign: 1 | -1 } {
  if (transitionStyle) {
    const isSlideIn = transitionStyle.startsWith('slide-') && !transitionStyle.startsWith('slide-out-')
    if (transitionStyle.endsWith('-left')) return { axis: 'x', sign: isSlideIn ? 1 : -1 }
    if (transitionStyle.endsWith('-right')) return { axis: 'x', sign: isSlideIn ? -1 : 1 }
    if (transitionStyle.endsWith('-top')) return { axis: 'y', sign: isSlideIn ? 1 : -1 }
    if (transitionStyle.endsWith('-bottom')) return { axis: 'y', sign: isSlideIn ? -1 : 1 }
  }
  if (frameDelta && (Math.abs(frameDelta[0]) > 1 || Math.abs(frameDelta[1]) > 1)) {
    if (Math.abs(frameDelta[0]) >= Math.abs(frameDelta[1])) {
      return { axis: 'x', sign: frameDelta[0] >= 0 ? 1 : -1 }
    }
    return { axis: 'y', sign: frameDelta[1] >= 0 ? 1 : -1 }
  }
  return { axis: 'free', sign: 1 }
}

/**
 * Computes continuous drag-scrub progress in `[0, 1]` from pointer displacement
 * along the transition's drag axis (`progress = clamp(delta / distance, 0, 1)`).
 */
export function computeDragScrubProgress(
  dx: number,
  dy: number,
  distancePx: number,
  axis: DragScrubAxis = 'free',
  sign: 1 | -1 = 1,
): number {
  const safeDist = Math.max(1, Number.isFinite(distancePx) ? distancePx : 1)
  const rawDelta = axis === 'x' ? dx * sign : axis === 'y' ? dy * sign : Math.hypot(dx, dy)
  if (!Number.isFinite(rawDelta) || rawDelta <= 0) return 0
  return Math.min(1, Math.max(0, rawDelta / safeDist))
}

/**
 * Decides whether a released interactive drag transition should commit to the
 * destination (`true`) or spring-revert to the source (`false`).
 */
export function shouldCommitDragScrub(
  progress: number,
  velocityPxPerMs: number,
  commitProgress = DRAG_SCRUB_COMMIT_PROGRESS,
  commitVelocity = DRAG_SCRUB_COMMIT_VELOCITY_PX_PER_MS,
): boolean {
  if (!Number.isFinite(progress)) return false
  if (progress > commitProgress) return true
  return Number.isFinite(velocityPxPerMs) && velocityPxPerMs > commitVelocity && progress > 0.05
}
