import type { GpuScene } from './types'

/** Shader specialization removes unreachable dispatch branches; it never changes the numeric program. */
export const baseCompositorModes=[1,2,12,15,19,21,23,24,25,26,27,28,29,30]
export const SOLID_BIN_DRAW_MODE = 79
export const SKETCH_LAYER_GAUSSIAN_MODE = 98
export function compositorModes(scene: GpuScene, omitUnusedEffects = false) {
  const nodes = Object.values(scene.nodes)
  const modes = new Set(nodes.length ? baseCompositorModes : [12])
  if (omitUnusedEffects) {
    if (!nodes.some(node => node.effects.some(effect =>
      effect.visible && (effect.kind === 'background-blur' || effect.kind === 'glass')))) {
      // These passes isolate, replace, capture and expand blurred backdrops.
      for (const mode of [15, 25, 26, 27]) modes.delete(mode)
    }
    // Only the final scene resolve uses the supersampled output variants.
    if (!scene.resolve || scene.coherentSamples) modes.delete(21)
    if (!scene.resolve || !scene.coherentSamples) modes.delete(24)
    if (!nodes.some(node => node.maskType === 'luminance')) modes.delete(30)
    if (!scene.integratedBlur) modes.delete(29)
  }
  if (scene.coherentSamples) modes.add(scene.resolve ? 24 : 23)
  else if (scene.resolve) modes.add(21)
  if (scene.presentation) { modes.add(18); modes.add(33) }
  if (scene.shadowSpreadPaths && Object.keys(scene.shadowSpreadPaths).length > 0) modes.add(0)
  for (const n of nodes) {
    if (n.sketchLayerGaussian) modes.add(SKETCH_LAYER_GAUSSIAN_MODE)
    if (n.tint) modes.add(67)
    if (n.blend !== 'normal' || n.fills.some((p) => p.blend !== 'normal') || n.strokes.some((s) => s.paint.blend !== 'normal')) modes.add(3)
    for (const effect of n.effects) {
    if (!effect.visible) continue
    if (effect.blend && effect.blend !== 'normal') modes.add(3)
    if (effect.kind === 'shadow' || effect.kind === 'inner-shadow') {
      modes.add(6)
      if (effect.spread) modes.add(5)
      if (effect.shadowKnockout && n.shadowPaintAlpha !== undefined) modes.add(63)
    }
    if (effect.kind === 'glass') {
    if (n.glassShape && effect.glass) modes.add(34)
    else { modes.add(9); modes.add(10); modes.add(11) }
    }
      if (effect.kind === 'noise') modes.add(7)
      if (effect.colorControls) modes.add(60)
      if (effect.kind === 'motion-blur') modes.add(61)
      if (effect.kind === 'zoom-blur') modes.add(62)
      if (effect.kind === 'texture') modes.add(8)
      // Managed/cropped floating backdrop and layer blur use the endpoint compositor.
      // Analytic SDR backdrop uses the composed three-box Gaussian ramp; byte backdrop keeps the variable-radius tent.
      if (effect.gradientBlur?.sketch) modes.add(64)
      else if (effect.kind === 'background-blur' && effect.gradientBlur) {
        if (!scene.floatCompositing) modes.add(65)
        else {
          if (scene.integratedBlur !== true && !scene.colorManagement) modes.add(66)
          if (scene.integratedBlur !== false || !!scene.colorManagement) modes.add(46)
        }
      }
      else if (effect.kind === 'blur' && effect.gradientBlur) modes.add(46)
    }
  }
  return modes
}
