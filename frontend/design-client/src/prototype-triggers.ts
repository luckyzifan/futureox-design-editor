/** Pointer, keyboard and maintained-trigger policy for the prototype player.
 * One-shot enter/leave and mouse down/up stay independent of while-hovering
 * and while-pressing, including the action that runs when the hold ends. */
export const PROTOTYPE_TRIGGER_SCHEMA = 37
export const PROTOTYPE_TRIGGERS = [
  'click', 'hover', 'leave', 'after-delay', 'drag', 'key', 'mouse-down', 'mouse-up', 'touch-down', 'touch-up', 'while-hovering', 'while-pressing', 'on-media-hit', 'on-media-end',
] as const
export type PrototypeTrigger = (typeof PROTOTYPE_TRIGGERS)[number]

export function isPointerDelayTrigger(trigger: PrototypeTrigger): trigger is 'hover' | 'leave' {
  return trigger === 'hover' || trigger === 'leave'
}

/** Only enter/leave share a delay. An after-delay timeout or legacy media
 * timestamp must never accidentally become a pointer delay. */
export function setTriggerAndDelay(event: { trigger: PrototypeTrigger; delayMs?: number }, next: PrototypeTrigger, defaultTimeout: number) {
  if (next === 'after-delay') {
    if (event.trigger !== next || event.delayMs === undefined) event.delayMs = defaultTimeout
  } else if (!isPointerDelayTrigger(next) || !isPointerDelayTrigger(event.trigger)) delete event.delayMs
  event.trigger = next
}

const EXTENDED = new Set<string>(['drag', 'key', 'mouse-down', 'mouse-up', 'touch-down', 'touch-up', 'while-hovering', 'while-pressing', 'on-media-hit', 'on-media-end'])
const KERNEL_NAMED_KEYS = new Set(['Enter', 'Space', 'Escape', 'Tab', 'Backspace', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])
const EXTENDED_NAMED_KEYS = new Set([
  'Delete', 'Home', 'End', 'PageUp', 'PageDown',
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
])
const NAMED_KEY_CANONICAL = new Map<string, string>(
  [...KERNEL_NAMED_KEYS, ...EXTENDED_NAMED_KEYS].map(key => [key.toLowerCase(), key]),
)
const PUNCTUATION_KEYS = new Set(['-', '=', '/'])
export const PROTOTYPE_KEY_MODIFIERS = ['Cmd', 'Ctrl', 'Alt', 'Shift'] as const
export type PrototypeKeyModifier = (typeof PROTOTYPE_KEY_MODIFIERS)[number]
const MODIFIER_ALIASES: Record<string, PrototypeKeyModifier> = {
  cmd: 'Cmd',
  command: 'Cmd',
  meta: 'Cmd',
  '⌘': 'Cmd',
  ctrl: 'Ctrl',
  control: 'Ctrl',
  '⌃': 'Ctrl',
  alt: 'Alt',
  option: 'Alt',
  opt: 'Alt',
  '⌥': 'Alt',
  shift: 'Shift',
  '⇧': 'Shift',
}
const CODE_TO_BASE_KEY: Record<string, string> = {
  Minus: '-',
  Equal: '=',
  Slash: '/',
  Space: 'Space',
  Enter: 'Enter',
  Escape: 'Escape',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
}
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
function normalizeGamepadKey(value: string): string | undefined {
  const pad = /^Gamepad:(\d{1,2})$/.exec(value)
  if (!pad) return undefined
  const button = Number(pad[1])
  if (!Number.isInteger(button) || button > 16 || String(button) !== pad[1]) return undefined
  return `Gamepad:${button}`
}
function normalizeBaseKey(value: string): string | undefined {
  if (!value) return undefined
  if (value === ' ' || value === 'Spacebar') return 'Space'
  if (value.length === 1 && /[a-z]/i.test(value)) return value.toUpperCase()
  if (value.length === 1 && /[0-9]/.test(value)) return value
  if (PUNCTUATION_KEYS.has(value)) return value
  if (value.toLowerCase() === 'del') return 'Delete'
  return NAMED_KEY_CANONICAL.get(value.toLowerCase())
}
/** True iff the key is accepted directly by Rust `prototype::valid_prototype_key`. */
export function isKernelPrototypeKey(value: unknown): boolean {
  if (typeof value !== 'string' || !value) return false
  if (KERNEL_NAMED_KEYS.has(value)) return true
  if (value.length === 1 && /^[A-Z0-9]$/.test(value)) return true
  return normalizeGamepadKey(value) === value
}
/** Canonical key stored on a `key` interaction (including modifier combos and
 * function/punctuation/navigation keys). Undefined means unsupported. */
export function normalizePrototypeKey(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined
  const trimmed = value === ' ' ? ' ' : value.trim()
  if (!trimmed) return undefined
  const gamepad = normalizeGamepadKey(trimmed)
  if (gamepad) return gamepad
  const single = normalizeBaseKey(trimmed)
  if (single) return single
  if (!trimmed.includes('+')) return undefined
  const parts = trimmed.split('+').map(part => part.trim())
  if (parts.length < 2 || parts.some(part => !part)) return undefined
  const baseKey = normalizeBaseKey(parts[parts.length - 1])
  if (!baseKey) return undefined
  const modSet = new Set<PrototypeKeyModifier>()
  for (let i = 0; i < parts.length - 1; i++) {
    const mod = MODIFIER_ALIASES[parts[i].toLowerCase()]
    if (!mod) return undefined
    modSet.add(mod)
  }
  const ordered = PROTOTYPE_KEY_MODIFIERS.filter(mod => modSet.has(mod))
  return ordered.length ? `${ordered.join('+')}+${baseKey}` : undefined
}
export function splitPrototypeKey(value: unknown): { modifiers: PrototypeKeyModifier[]; baseKey: string } | undefined {
  const canonical = normalizePrototypeKey(value)
  if (!canonical || canonical.startsWith('Gamepad:')) return undefined
  const parts = canonical.split('+')
  const baseKey = parts[parts.length - 1]
  const modifiers = parts.slice(0, -1).filter((part): part is PrototypeKeyModifier =>
    (PROTOTYPE_KEY_MODIFIERS as readonly string[]).includes(part))
  return { modifiers, baseKey }
}
export function composePrototypeKey(
  modifiers: readonly PrototypeKeyModifier[],
  baseKey: string,
): string | undefined {
  const normalizedBase = normalizeBaseKey(baseKey)
  if (!normalizedBase) return undefined
  const modSet = new Set(modifiers)
  const ordered = PROTOTYPE_KEY_MODIFIERS.filter(mod => modSet.has(mod))
  return ordered.length ? `${ordered.join('+')}+${normalizedBase}` : normalizedBase
}
/** Human-friendly display label for editor UI inputs (`⌘+K`, `Ctrl+Shift+F1`, etc.). */
export function formatPrototypeKeyDisplay(value: string | undefined): string {
  const canonical = normalizePrototypeKey(value)
  if (!canonical) return value ?? ''
  if (canonical.startsWith('Gamepad:')) return canonical
  return canonical.split('+').map(part => (part === 'Cmd' ? '⌘' : part)).join('+')
}
function baseKeyFromKeyboardEvent(event: Pick<KeyboardEvent, 'key'> & { code?: string }): string | undefined {
  if (event.key === 'Meta' || event.key === 'Control' || event.key === 'Alt' || event.key === 'Shift') return undefined
  const direct = normalizeBaseKey(event.key)
  if (direct) return direct
  const code = event.code
  if (!code) return undefined
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (/^F(?:[1-9]|1[0-2])$/.test(code)) return code
  return CODE_TO_BASE_KEY[code]
}
/** Resolve a live KeyboardEvent (with optional Cmd/Ctrl/Alt/Shift modifiers)
 * into a canonical prototype key string for player trigger matching. */
export function prototypeKeyFromKeyboardEvent(
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing'> & { code?: string },
): string | undefined {
  if (event.isComposing) return undefined
  const base = baseKeyFromKeyboardEvent(event)
  if (!base) return undefined
  const mods: PrototypeKeyModifier[] = []
  if (event.metaKey) mods.push('Cmd')
  if (event.ctrlKey) mods.push('Ctrl')
  if (event.altKey) mods.push('Alt')
  if (event.shiftKey) mods.push('Shift')
  return composePrototypeKey(mods, base)
}
/** The recorder owns only ordinary supported prototype keys (plus Shift+key and
 * function/punctuation/navigation keys). Navigation and document shortcuts
 * (Meta/Ctrl/Alt, Tab, Escape) must not overwrite the stored trigger key. */
export function prototypeRecordedKey(
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'isComposing'> & { shiftKey?: boolean; code?: string },
): string | undefined {
  if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.key === 'Tab' || event.key === 'Escape') return undefined
  const base = baseKeyFromKeyboardEvent(event)
  if (!base || base === 'Tab' || base === 'Escape') return undefined
  return event.shiftKey ? composePrototypeKey(['Shift'], base) : base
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

// Legacy mouse-only prototypes still respond to taps. Once the author
// supplies either touch phase, the entire contact uses the touch path.
export function hasTouchTrigger(events: readonly { trigger: PrototypeTrigger }[]) {
  return events.some(item => item.trigger === 'touch-down' || item.trigger === 'touch-up')
}

export type PrototypeGesture = { id: string; x: number; y: number; dragged: boolean; touch?: boolean }
export type PrototypePointerEvent =
  | { type: 'enter' | 'leave' | 'up' | 'click'; id: string }
  | { type: 'cancel'; id: string }
  | { type: 'down'; id: string; x: number; y: number; touch?: boolean }
  | { type: 'move'; id: string; x: number; y: number }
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
        gesture: { id: event.id, x: event.x, y: event.y, dragged: false, ...(event.touch ? { touch: true } : {}) },
        suppressClick: false,
        cues: [run(event.touch ? 'touch-down' : 'mouse-down'), run('while-pressing')],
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
        cues: [run(gesture?.touch ? 'touch-up' : 'mouse-up'), end('while-pressing')],
      }
    case 'cancel':
      return {
        gesture: null,
        suppressClick: true,
        cues: gesture?.touch ? [end('while-pressing')] : [run('mouse-up'), end('while-pressing')],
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
  layerDelta?: readonly [number, number],
): { axis: DragScrubAxis; sign: 1 | -1 } {
  if (transitionStyle) {
    const isSlideIn = transitionStyle.startsWith('slide-') && !transitionStyle.startsWith('slide-out-')
    if (transitionStyle.endsWith('-left')) return { axis: 'x', sign: isSlideIn ? 1 : -1 }
    if (transitionStyle.endsWith('-right')) return { axis: 'x', sign: isSlideIn ? -1 : 1 }
    if (transitionStyle.endsWith('-top')) return { axis: 'y', sign: isSlideIn ? 1 : -1 }
    if (transitionStyle.endsWith('-bottom')) return { axis: 'y', sign: isSlideIn ? -1 : 1 }
  }
  if (layerDelta && (Math.abs(layerDelta[0]) > 1 || Math.abs(layerDelta[1]) > 1)) {
    if (Math.abs(layerDelta[0]) >= Math.abs(layerDelta[1])) {
      return { axis: 'x', sign: layerDelta[0] >= 0 ? 1 : -1 }
    }
    return { axis: 'y', sign: layerDelta[1] >= 0 ? 1 : -1 }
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
