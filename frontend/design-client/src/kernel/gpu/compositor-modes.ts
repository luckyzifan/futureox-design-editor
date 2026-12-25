import type { GpuScene } from './types'
import { evaluatedGlass } from '../render-dependency'
import { isImmutablePacketNodeTable } from './scene-packet'

/** Shader specialization removes unreachable dispatch branches; it never changes the numeric program. */
export const baseCompositorModes=[1,2,12,15,19,21,23,24,25,26,27,28,29,30]
export const SOLID_BIN_DRAW_MODE = 79
export const SKETCH_LAYER_GAUSSIAN_MODE = 98
/** Every mode a pipeline binds to the compositor `fragment` entry through a
 * pipeline constant: the scene modes above, the byte and scalar coverage
 * tiers, and the presentation modes. Resampling (74, 75) uses its own entry.
 * Keep in step with compositorModes; the specialization test checks it. */
export const constantCompositorModes = [...new Set([
  ...baseCompositorModes, 0, 3, 5, 6, 7, 8, 9, 10, 11, 17, 18, 20, 33, 34, 46, 60, 61, 62, 63, 64, 65, 66, 67, SKETCH_LAYER_GAUSSIAN_MODE,
])].sort((a, b) => a - b)
const immutableModeCache = new WeakMap<GpuScene['nodes'], Map<string, Set<number>>>()
export function compositorModes(scene: GpuScene) {
  if (!isImmutablePacketNodeTable(scene.nodes)) return modesForNodes(scene, Object.values(scene.nodes))
  const key = [
    scene.coherentSamples ? 1 : 0, scene.resolve ? 1 : 0, scene.presentation ? 1 : 0,
    scene.shadowSpreadPaths && Object.keys(scene.shadowSpreadPaths).length > 0 ? 1 : 0,
    scene.floatCompositing ? 1 : 0,
    scene.integratedBlur === true ? 1 : scene.integratedBlur === false ? 2 : 0,
    scene.colorManagement ? 1 : 0,
  ].join('')
  let modesByKey = immutableModeCache.get(scene.nodes)
  if (!modesByKey) immutableModeCache.set(scene.nodes, modesByKey = new Map())
  let modes = modesByKey.get(key)
  if (!modes) {
    modes = modesForNodes(scene, Object.values(scene.nodes))
    modesByKey.set(key, modes)
    if (modesByKey.size > 64) modesByKey.delete(modesByKey.keys().next().value!)
  }
  return new Set(modes)
}

/** The mode scan already visits the node list. Neither empty nor singleton
 * scenes need an extra key scan or cache lookup to select the GL pipeline. */
export function webglCompositorModes(scene: GpuScene, managed: boolean) {
  const nodes = Object.values(scene.nodes)
  const modes = modesForNodes(scene, nodes, !managed)
  if (nodes.length) modes.add(3)
  return modes
}

function modesForNodes(scene: GpuScene, nodes: GpuScene['nodes'][string][], filtersOnly = false) {
  const modes = filtersOnly ? new Set<number>() : new Set(nodes.length ? baseCompositorModes : [12])
  if (!filtersOnly) {
    if (scene.coherentSamples) modes.add(scene.resolve ? 24 : 23)
    else if (scene.resolve) modes.add(21)
    if (scene.presentation) { modes.add(18); modes.add(33) }
    if (scene.shadowSpreadPaths && Object.keys(scene.shadowSpreadPaths).length > 0) modes.add(0)
  }
  for (const n of nodes) {
    if (!filtersOnly) {
      if (n.sketchLayerGaussian) modes.add(SKETCH_LAYER_GAUSSIAN_MODE)
      if (n.tint || n.tints?.length) modes.add(67)
      if (n.blend !== 'normal' || n.fills.some((p) => p.blend !== 'normal') || n.strokes.some((s) => s.paint.blend !== 'normal')) modes.add(3)
    }
    for (const effect of n.effects) {
      if (!effect.visible) continue
      if (effect.kind === 'motion-blur') modes.add(61)
      if (effect.kind === 'zoom-blur') modes.add(62)
      const gradient = (effect.kind === 'background-blur' || effect.kind === 'blur') && effect.gradientBlur
      if (gradient && !gradient.sketch && !scene.floatCompositing) modes.add(65)
      // The unmanaged WebGL driver only prepares the three filter modes above.
      if (filtersOnly) continue
      if (effect.blend && effect.blend !== 'normal') modes.add(3)
      if (effect.kind === 'shadow' || effect.kind === 'inner-shadow') {
        modes.add(6)
        if (effect.spread) modes.add(5)
        if (effect.shadowKnockout && n.shadowPaintAlpha !== undefined) modes.add(63)
      }
      if (effect.kind === 'glass') {
        if (n.glassShape && evaluatedGlass(effect)) modes.add(34)
        else { modes.add(9); modes.add(10); modes.add(11) }
      }
      if (effect.kind === 'noise') modes.add(7)
      if (effect.colorControls) modes.add(60)
      if (effect.kind === 'texture') modes.add(8)
      if (effect.kind === 'shader') modes.add(3)
      // Managed/cropped floating backdrop and layer blur use the endpoint compositor.
      // Analytic SDR backdrop uses the composed three-box Gaussian ramp; byte backdrop keeps the variable-radius tent.
      if (effect.gradientBlur?.sketch) modes.add(64)
      else if (gradient && scene.floatCompositing) {
        if (scene.integratedBlur !== true && !scene.colorManagement) modes.add(66)
        if (scene.integratedBlur !== false || !!scene.colorManagement) modes.add(46)
      }
    }
  }
  return modes
}
