import type { DesignNode } from './model'

/** Authoritative check matching Rust `individual_stroke::stroke_has_ink`. */
export function strokeHasInk(target: Pick<DesignNode, 'kind' | 'network' | 'strokeWeights'>, s: DesignNode['strokes'][number]): boolean {
  if (!s.visible) return false
  const supportsSides = (target.kind === 'rectangle' || target.kind === 'frame' || target.kind === 'section') && !target.network
  if (supportsSides) {
    const weights = s.sideWeights ?? target.strokeWeights
    if (weights) return weights.some(w => w > 0)
  }
  return s.width > 0
}
