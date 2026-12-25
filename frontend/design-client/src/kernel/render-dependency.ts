import type { Effect } from '../model'
import type { GpuNode } from './gpu/types'

const frozenOrPrimitive = (value: unknown): boolean =>
  value === null || typeof value !== 'object' || Object.isFrozen(value)
const verifiedFrozenData = new WeakSet<object>()
/** Plain JSON-compatible data whose complete reachable graph is frozen and
 * accessor-free. Only these values can safely reuse serialized/derived keys. */
export function isDeepFrozenData(root: unknown): boolean {
  if (root === null || typeof root !== 'object') return true
  if (verifiedFrozenData.has(root)) return true
  if (!Object.isFrozen(root)) return false
  const seen = new Set<object>(), stack: object[] = [root]
  while (stack.length) {
    const value = stack.pop()
    if (!value || verifiedFrozenData.has(value)) continue
    if (!Object.isFrozen(value)) return false
    if (seen.has(value)) continue
    seen.add(value)
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) return false
      for (let index = 0; index < value.length; index++) {
        const desc = Object.getOwnPropertyDescriptor(value, index)
        if (!desc) continue
        if (!('value' in desc)) return false
        if (desc.value && typeof desc.value === 'object') stack.push(desc.value)
      }
    } else {
      const proto = Object.getPrototypeOf(value)
      if (proto !== Object.prototype && proto !== null) return false
      if ('toJSON' in value) return false
      for (const key of Object.keys(value)) {
        const desc = Object.getOwnPropertyDescriptor(value, key)
        if (!desc || !('value' in desc)) return false
        if (desc.value && typeof desc.value === 'object') stack.push(desc.value)
      }
    }
  }
  for (const value of seen) verifiedFrozenData.add(value)
  return true
}
const frozenJsonCache = new WeakMap<object, string>()
export function cachedFrozenJson(value: object | undefined): string {
  if (!value || typeof value !== 'object' || !isDeepFrozenData(value)) return JSON.stringify(value)
  let json = frozenJsonCache.get(value)
  if (json === undefined) {
    json = JSON.stringify(value)
    frozenJsonCache.set(value, json)
  }
  return json
}
/** Capability classification only, not a kernel dependency certificate. Never
 * infer effect support from its radius: an unknown visible effect blocks reuse. */
const knownEffectCache = new WeakMap<readonly Effect[], boolean>()
function computeEffectsAreKnown(effects: readonly Effect[]): boolean {
  return effects.every(effect => !effect.visible ||
    ['shadow', 'inner-shadow', 'blur', 'background-blur', 'glass', 'noise', 'texture', 'color-controls', 'gaussian-blur', 'motion-blur', 'zoom-blur', 'shader'].includes(effect.kind))
}
function frozenEffectList(effects: readonly Effect[]): boolean {
  if (!Object.isFrozen(effects)) return false
  for (let index = 0; index < effects.length; index++) {
    if (!(index in effects)) continue
    const effect = effects[index]
    if (!effect || typeof effect !== 'object' || !Object.isFrozen(effect)) return false
  }
  return true
}
export function effectsAreKnown(effects: readonly Effect[]): boolean {
  const cached = knownEffectCache.get(effects)
  if (cached !== undefined) return cached
  const known = computeEffectsAreKnown(effects)
  if (frozenEffectList(effects)) knownEffectCache.set(effects, known)
  return known
}

const backdropCache = new WeakMap<readonly Effect[], { effect: Effect | undefined }>()
function frozenBackdropInputs(effects: readonly Effect[]): boolean {
  if (!Object.isFrozen(effects)) return false
  for (let index = 0; index < effects.length; index++) {
    if (!(index in effects)) return false
    const effect = effects[index]
    if (!effect || typeof effect !== 'object' || !Object.isFrozen(effect)) return false
    if (!frozenOrPrimitive(effect.glass) || !frozenOrPrimitive(effect.colorControls) ||
        !frozenOrPrimitive(effect.gradientBlur)) return false
  }
  return true
}
function findBackdropEffect(effects: Effect[]) {
  return effects.find(
    (e) => e.visible && (e.kind === 'glass' || e.kind === 'background-blur') &&
      (backdropRadius(e) > 0 ||
        (e.colorControls !== undefined && (e.colorControls.brightness !== 0 || e.colorControls.contrast !== 1 || e.colorControls.saturation !== 1 || e.colorControls.hue !== 0)) ||
        (e.kind === 'glass' &&
          (e.glass
            ? e.glass.refraction !== 0 ||
              e.glass.dispersion !== 0 ||
              e.glass.lightIntensity !== 0
            : e.amount !== 0 || e.opacity !== 0))),
  )
}
export function backdropEffect(effects: Effect[]) {
  const cached = backdropCache.get(effects)
  if (cached) return cached.effect
  const effect = findBackdropEffect(effects)
  if (frozenBackdropInputs(effects)) backdropCache.set(effects, { effect })
  return effect
}
/** Mirror Rust `Effect::evaluated_glass()` so legacy zero-refraction glass matches CPU/GPU. */
export function evaluatedGlass(effect: Effect): Effect['glass'] {
  if (effect.kind !== 'glass') return undefined
  if (effect.glass) return effect.glass
  if (effect.amount === 0 && effect.opacity === 0 && effect.radius > 0) {
    return { depth: 8, refraction: 0, dispersion: 0, lightAngle: 45, lightIntensity: 0 }
  }
  return undefined
}

const backdropRadiusCache = new WeakMap<Effect, number>()
export function backdropRadius(effect: Effect) {
  const cached = backdropRadiusCache.get(effect)
  if (cached !== undefined) return cached
  const radius = effect.sketchBackdrop && effect.kind === 'glass' ? effect.radius
    : evaluatedGlass(effect) ? Math.max(1, effect.radius)
    : effect.radius * Math.max(1, effect.gradientBlur?.startCount ?? 1, effect.gradientBlur?.endCount ?? 1)
  if (effect && typeof effect === 'object' && Object.isFrozen(effect) &&
      frozenOrPrimitive(effect.gradientBlur)) backdropRadiusCache.set(effect, radius)
  return radius
}

export type SourceReuseReason = 'isolated' | 'missing' | 'dynamic' | 'mask' |
  'passthrough' | 'backdrop' | 'unknown-effect' | 'empty' | 'invalid-bounds'
export type SourceReuseClassification = { reusable: boolean; reason: SourceReuseReason }

/** One shared admission predicate for retained compiled sources. The caller
 * still owns identity, quality, sample-plane, resource and runtime validity.
 * Internal masks, clipping, opacity and known effects stay inside the source;
 * external backdrop reads must be recomputed. Bounds are compiler-issued.
 * unknownSubtreeEffects comes from the immutable scene index, not authored bounds. */
export function classifyCompiledSourceReuse(node: GpuNode | undefined,
  unknownSubtreeEffects = false): SourceReuseClassification {
  let reason: SourceReuseReason = 'isolated'
  if (!node) reason = 'missing'
  else if (unknownSubtreeEffects || !effectsAreKnown(node.effects)) reason = 'unknown-effect'
  else if (node.previewDynamic) reason = 'dynamic'
  else if (node.mask) reason = 'mask'
  else if (node.passthrough) reason = 'passthrough'
  else if (backdropEffect(node.effects)) reason = 'backdrop'
  else if (![node.rect.x, node.rect.y, node.rect.w, node.rect.h].every(Number.isFinite)) reason = 'invalid-bounds'
  else if (node.rect.w <= 0 || node.rect.h <= 0) reason = 'empty'
  return { reusable: reason === 'isolated', reason }
}
