import type { Effect } from '../../model'
import type { GpuNode } from './types'

/** True when a visible Sketch Liquid Glass effect supplies the outer shadow
 * silhouette even though its hidden fill leaves the rendered body transparent. */
export function castsGlassShadowSilhouette(n: GpuNode): boolean {
  return n.effects.some(effect => effect.visible && effect.kind === 'glass')
}

/** Use geometry for an outer shadow body that is transparent in rendered alpha. */
export function glassShadowMode(n: GpuNode, fx: Effect, available: boolean) {
  if (fx.kind !== 'shadow' || !available || !castsGlassShadowSilhouette(n)) return undefined
  return {
    geometric: fx.showShadowBehindNode !== true &&
      (fx.shadowKnockout === true || fx.showShadowBehindNode === false),
  }
}

export function hasBlendedOuterShadow(n: GpuNode): boolean {
  if (n.mask) return false
  if (n.separateOuterShadows) return true
  let sawBlended = false, sawAny = false
  for (const fx of n.effects) {
    if (!fx.visible) continue
    if (fx.kind === 'shadow') {
      sawAny = true
      if ((fx.blend ?? 'normal') !== 'normal') sawBlended = true
    } else if (sawAny && (fx.kind === 'blur' || fx.kind === 'gaussian-blur' || fx.kind === 'motion-blur' || fx.kind === 'zoom-blur')) {
      return false
    }
  }
  return sawBlended
}
