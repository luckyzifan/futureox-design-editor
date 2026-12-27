import type { GpuScene } from './types'
import { evaluatedGlass } from '../render-dependency'
import { isImmutablePacketNodeTable } from './scene-packet'
import { WINDOWS_FILL, WINDOWS_IMAGE, WINDOWS_SOLID } from './windows-paint'
import { WINDOWS_NORMAL_BACKDROP } from './windows-normal-backdrop'

/** Shader specialization removes unreachable dispatch branches; it never changes the numeric program. */
export const baseCompositorModes=[1,2,12,15,19,21,23,24,25,26,27,28,29,30]
// These programs have explicit gates at every renderer call site. Avoid
// expanding the dynamic backdrop blend tree in DXC for plain Windows frames.
// Source and idle warmup use the same subset until a scene actually needs them.
export const windowsConditionalModes = [25, 26, 27, 28, 30, WINDOWS_NORMAL_BACKDROP]
export const windowsWarmModes = baseCompositorModes.filter(mode => !windowsConditionalModes.includes(mode))

// A readback never batches display solids. Restrict the cold path to scenes
// that also cannot submit shadow-over or any of the conditional backdrop modes.
export function plainWindowsReadback(scene: GpuScene) {
  return import.meta.env.VITE_DESIGN_SHADER_SPECIALIZATION !== '0' && !scene.softwareRaster &&
    !scene.coherentSamples && !scene.resolve && !scene.presentation && scene.roots.length > 0 &&
    Object.values(scene.nodes).every(n => !n.effects.length && !n.passthrough &&
      !n.rotatedBackdropBounds && !n.mask && !n.maskId && !n.maskType)
}

/** Only a prepared Windows display variant can replace normal backdrop draws.
 * A different blend must still require the original mode, even on a stale plan. */
export function compositorPipelineMode(u: Float32Array, ready: ReadonlyMap<number, unknown>) {
  const mode = u[16]
  if (mode === 2 && ready.has(WINDOWS_FILL) && ready.has(WINDOWS_IMAGE))
    return Math.trunc(u[28]) === 3 ? WINDOWS_IMAGE : WINDOWS_FILL
  if (mode === 2 && u[28] === 0 && ready.has(WINDOWS_SOLID)) return WINDOWS_SOLID
  return mode === 25 && u[17] === 0 && !ready.has(25) && ready.has(WINDOWS_NORMAL_BACKDROP)
    ? WINDOWS_NORMAL_BACKDROP : mode
}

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
export function compositorModes(scene: GpuScene, windowsDisplay = false, normalBackdrop = false) {
  normalBackdrop = normalBackdrop && windowsDisplay && !scene.softwareRaster
  if (!isImmutablePacketNodeTable(scene.nodes)) return modesForNodes(scene, Object.values(scene.nodes), false, windowsDisplay, normalBackdrop)
  const key = [
    windowsDisplay ? normalBackdrop ? 2 : 1 : 0,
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
    modes = modesForNodes(scene, Object.values(scene.nodes), false, windowsDisplay, normalBackdrop)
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

function modesForNodes(scene: GpuScene, nodes: GpuScene['nodes'][string][], filtersOnly = false, windowsDisplay = false, normalBackdrop = false) {
  const base = windowsDisplay ? windowsWarmModes : baseCompositorModes
  const modes = filtersOnly ? new Set<number>() : new Set(nodes.length ? base : [12])
  if (!filtersOnly) {
    if (scene.coherentSamples) modes.add(scene.resolve ? 24 : 23)
    else if (scene.resolve) modes.add(21)
    if (scene.presentation) { modes.add(18); modes.add(33) }
    if (scene.shadowSpreadPaths && Object.keys(scene.shadowSpreadPaths).length > 0) modes.add(0)
  }
  for (const n of nodes) {
    if (windowsDisplay) {
      // Rotated capture can replace a backdrop without an active effect.
      if (n.rotatedBackdropBounds) modes.add(normalBackdrop && n.blend === 'normal' ? WINDOWS_NORMAL_BACKDROP : 25).add(26).add(27)
      if (n.passthrough) modes.add(28)
      if (n.maskType === 'luminance') modes.add(30)
    }
    if (!filtersOnly) {
      if (n.sketchLayerGaussian) modes.add(SKETCH_LAYER_GAUSSIAN_MODE)
      if (n.tint || n.tints?.length) modes.add(67)
      if (n.blend !== 'normal' || n.fills.some((p) => p.blend !== 'normal') || n.strokes.some((s) => s.paint.blend !== 'normal')) modes.add(3)
    }
    for (const effect of n.effects) {
      if (!effect.visible) continue
      // Conservatively cover both analytic and coherent backdrop renderers,
      // including zero-radius color adjustments and the legacy glass path.
      if (windowsDisplay && (effect.kind === 'background-blur' || effect.kind === 'glass'))
        modes.add(normalBackdrop && n.blend === 'normal' ? WINDOWS_NORMAL_BACKDROP : 25).add(26).add(27)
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
  // A single dynamic replacement covers the entire mixed scene.
  if (windowsDisplay && modes.has(25)) modes.delete(WINDOWS_NORMAL_BACKDROP)
  return modes
}
