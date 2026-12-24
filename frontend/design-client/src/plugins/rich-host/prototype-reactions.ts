import type { Interaction, PrototypeAction, PrototypeEasing } from '../../prototype'
import { resolvePrototypeMotion } from '../../prototype-motion'

const easingTypes: Partial<Record<PrototypeEasing, string>> = {
  linear: 'LINEAR', 'ease-in': 'EASE_IN', 'ease-out': 'EASE_OUT', 'ease-in-out': 'EASE_IN_AND_OUT',
}

function triggerOf(event: Interaction) {
  switch (event.trigger) {
    case 'click': return { type: 'ON_CLICK' }
    case 'hover': return { type: 'MOUSE_ENTER', delay: 0, deprecatedVersion: false }
    case 'leave': return { type: 'MOUSE_LEAVE', delay: 0, deprecatedVersion: false }
    case 'drag': return { type: 'ON_DRAG' }
    case 'mouse-down': return { type: 'MOUSE_DOWN', delay: 0, deprecatedVersion: false }
    case 'mouse-up': return { type: 'MOUSE_UP', delay: 0, deprecatedVersion: false }
    case 'while-hovering': return { type: 'ON_HOVER', delay: 0, deprecatedVersion: false }
    case 'while-pressing': return { type: 'ON_PRESS', delay: 0, deprecatedVersion: false }
    case 'key': return { type: 'ON_KEY_DOWN', keyCodes: event.key === 'Enter' ? [13] : [] }
    case 'after-delay': return { type: 'AFTER_TIMEOUT', timeout: (event.delayMs ?? 0) / 1000 }
  }
}

function navigationOf(action: PrototypeAction) {
  if (action.kind !== 'navigate' || !action.target || action.transitionDurationVar ||
      action.transitionEasingVar || action.transitionResetInteractiveComponents ||
      action.mediaAction || action.mediaSkipByAmount !== undefined || action.mediaSkipToTime !== undefined) return
  const motion = resolvePrototypeMotion(action, action.durationMs, action.easingCurve)
  let transition = null
  if (motion.durationMs > 0 && action.transitionStyle !== 'none') {
    const easing = motion.easing && easingTypes[motion.easing]
    if (!easing || (action.transitionStyle && action.transitionStyle !== 'dissolve') ||
        (!action.transitionStyle && action.transitionShouldSmartAnimate === false)) return
    transition = {
      type: action.transitionStyle === 'dissolve' ? 'DISSOLVE' : 'SMART_ANIMATE',
      duration: motion.durationMs / 1000, easing: { type: easing },
    }
  }
  return {
    type: 'NODE', destinationId: action.target, navigation: 'NAVIGATE', transition,
    preserveScrollPosition: action.transitionPreserveScroll === true && action.transitionResetScrollPosition !== true,
    ...(action.transitionResetVideoPosition !== undefined ? { resetVideoPosition: action.transitionResetVideoPosition } : {}),
  }
}

/** Export whole representable interactions: changing the action list changes the reaction. */
export function readNavigationReactions(events: readonly Interaction[]) {
  return events.flatMap(event => {
    if (event.condition || !event.actions.length) return []
    const actions = event.actions.map(navigationOf)
    if (!actions.every(action => action !== undefined)) return []
    return [{ trigger: triggerOf(event), actions, action: actions[0] }]
  })
}

function parseTrigger(value: unknown): { trigger: Interaction['trigger']; delayMs?: number; key?: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const trigger = value as Record<string, unknown>
  switch (trigger.type) {
    case 'ON_CLICK': return { trigger: 'click' }
    case 'MOUSE_ENTER': return { trigger: 'hover' }
    case 'MOUSE_LEAVE': return { trigger: 'leave' }
    case 'ON_DRAG': return { trigger: 'drag' }
    case 'MOUSE_DOWN': return { trigger: 'mouse-down' }
    case 'MOUSE_UP': return { trigger: 'mouse-up' }
    case 'ON_HOVER': return { trigger: 'while-hovering' }
    case 'ON_PRESS': return { trigger: 'while-pressing' }
    case 'ON_KEY_DOWN': return { trigger: 'key', key: 'Enter' }
    case 'AFTER_TIMEOUT': {
      const timeout = typeof trigger.timeout === 'number' && Number.isFinite(trigger.timeout) && trigger.timeout >= 0 && trigger.timeout <= 10000
        ? trigger.timeout : null
      return timeout === null ? null : { trigger: 'after-delay', delayMs: Math.round(timeout * 1000) }
    }
    default: return null
  }
}

const EASING_TO_MODEL: Record<string, PrototypeEasing> = {
  LINEAR: 'linear', EASE_IN: 'ease-in', EASE_OUT: 'ease-out', EASE_IN_AND_OUT: 'ease-in-out',
}

/** Parse Figma Reaction arrays into local prototype interactions. Only NODE
 * navigate actions are representable; unsupported input fails closed. */
export function writeNavigationReactions(value: unknown): Interaction[] {
  if (!Array.isArray(value)) throw Object.assign(new Error('Reactions must be an array'), { code: 'invalid_value' })
  if (value.length > 64) throw Object.assign(new Error('Reactions are limited to 64 entries'), { code: 'plugin_limit' })
  const events: Interaction[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw Object.assign(new Error('Reaction must be an object'), { code: 'invalid_value' })
    const reaction = raw as Record<string, unknown>
    const parsed = parseTrigger(reaction.trigger)
    if (!parsed) throw Object.assign(new Error('Reaction trigger is not supported'), { code: 'unsupported_api' })
    const rawActions = Array.isArray(reaction.actions) ? reaction.actions : reaction.action ? [reaction.action] : []
    if (!rawActions.length) throw Object.assign(new Error('Reaction needs at least one action'), { code: 'invalid_value' })
    if (rawActions.length > 16) throw Object.assign(new Error('Reaction actions are limited to 16 entries'), { code: 'plugin_limit' })
    const actions: PrototypeAction[] = rawActions.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item))
        throw Object.assign(new Error('Reaction action must be an object'), { code: 'invalid_value' })
      const action = item as Record<string, unknown>
      if (action.type !== 'NODE' || action.navigation !== 'NAVIGATE' || typeof action.destinationId !== 'string' || !action.destinationId || action.destinationId.length > 128)
        throw Object.assign(new Error('Only NODE NAVIGATE reactions are supported'), { code: 'unsupported_api' })
      const next: PrototypeAction = { kind: 'navigate', target: action.destinationId }
      if (action.transition && typeof action.transition === 'object' && !Array.isArray(action.transition)) {
        const transition = action.transition as Record<string, unknown>
        if (transition.type !== 'DISSOLVE' && transition.type !== 'SMART_ANIMATE')
          throw Object.assign(new Error('Reaction transition type is not supported'), { code: 'unsupported_api' })
        const duration = typeof transition.duration === 'number' && Number.isFinite(transition.duration) && transition.duration >= 0 && transition.duration <= 10000
          ? transition.duration : null
        if (duration === null) throw Object.assign(new Error('Reaction transition duration is invalid'), { code: 'invalid_value' })
        const easingRaw = transition.easing && typeof transition.easing === 'object' && !Array.isArray(transition.easing)
          ? String((transition.easing as Record<string, unknown>).type ?? '') : ''
        const easing = Object.hasOwn(EASING_TO_MODEL, easingRaw) ? EASING_TO_MODEL[easingRaw] : undefined
        if (!easing) throw Object.assign(new Error('Reaction transition easing is not supported'), { code: 'unsupported_api' })
        if (duration > 0) {
          next.durationMs = Math.round(duration * 1000)
          next.easingCurve = easing
          next.transitionStyle = transition.type === 'DISSOLVE' ? 'dissolve' : undefined
          if (transition.type === 'SMART_ANIMATE' && (transition.duration as number) > 0) {
            // SMART_ANIMATE is the default motion when transitionStyle is omitted.
            delete next.transitionStyle
          }
        }
      }
      if (action.preserveScrollPosition === true) {
        next.transitionPreserveScroll = true
        next.transitionResetScrollPosition = false
      }
      if (typeof action.resetVideoPosition === 'boolean') next.transitionResetVideoPosition = action.resetVideoPosition
      return next
    })
    const event: Interaction = { trigger: parsed.trigger, actions }
    if (parsed.delayMs !== undefined) event.delayMs = parsed.delayMs
    if (parsed.key !== undefined) event.key = parsed.key
    events.push(event)
  }
  return events
}
