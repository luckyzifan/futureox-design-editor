import type { GpuScene, PathMesh } from './types'
import { gaussianPrefixDemand } from './gaussian-selection'

/** Pure node-table aggregates consumed by WebGpuDriver.prepareScene. The scan
 * reads only decode-immutable data (the node table and its paints, effects and
 * regions); every per-device gate (managed/hdr/gaussian auto/canvas blur) stays
 * at the derive site, so one memo serves all driver configurations. GpuScene
 * node content is copy-on-write after decoding — translated scenes, pose-leaf
 * splices and selection scopes rebuild the node table instead of mutating it —
 * which is the same lifetime invariant the scene index and solid-bin plan
 * memos already rely on. */
export type SceneEffectScan = {
  /** Fill, stroke and source-filter mask paths in node enumeration order. */
  paths: PathMesh[]
  /** Some masked node's group carries a visible image fill. */
  maskedImageGroup: boolean
  hasReducedGaussian: boolean
  hasSoftEffects: boolean
  hasSourceFilters: boolean
  hasVariableGradientBlurSketch: boolean
  hasVariableGradientBlurBackdrop: boolean
  /** Regional gaussian candidate: unsplit gaussianRegion, or an analytic
   * region carrying a visible gaussian-blur effect. */
  hasRegionalGaussianCandidate: boolean
  hasVisibleGaussianBlur: boolean
  hasGaussianPrefixDemand: boolean
  hasCanvasGaussianNode: boolean
  hasProceduralTexture: boolean
}

const scans = new WeakMap<GpuScene, SceneEffectScan>()
let scanCount = 0
/** Full node-table scans actually performed; memo hits never increment. */
export function sceneEffectScanCount(): number {
  return scanCount
}
export function resetSceneEffectScanCount(): void {
  scanCount = 0
}

export function sceneEffectScan(scene: GpuScene): SceneEffectScan {
  const memo = scans.get(scene)
  if (memo) return memo
  scanCount++
  let maskedImageGroup = false, hasReducedGaussian = false, hasSoftEffects = false,
    hasSourceFilters = false, hasVariableGradientBlurSketch = false,
    hasVariableGradientBlurBackdrop = false, hasRegionalGaussianCandidate = false,
    hasVisibleGaussianBlur = false, hasGaussianPrefixDemand = false,
    hasCanvasGaussianNode = false, hasProceduralTexture = false
  const paths: PathMesh[] = []
  for (const n of Object.values(scene.nodes)) {
    if (!maskedImageGroup && n.maskId)
      maskedImageGroup = n.children.some(id => scene.nodes[id]?.fills.some(fill => fill.visible && fill.kind === 'image'))
    hasReducedGaussian ||= n.gaussianRegion?.factor !== undefined
    hasSoftEffects ||= n.effects.some(effect => effect.visible && effect.radius > 0)
    hasSourceFilters ||= !!n.sourceFilterField
    hasGaussianPrefixDemand ||= gaussianPrefixDemand(n)
    for (const effect of n.effects) {
      if (!effect.visible) continue
      if (effect.gradientBlur) {
        if (effect.gradientBlur.sketch) hasVariableGradientBlurSketch = true
        if (effect.kind === 'background-blur') hasVariableGradientBlurBackdrop = true
      }
      if (effect.kind === 'gaussian-blur') {
        hasVisibleGaussianBlur = true
        if (n.analyticRegion) hasRegionalGaussianCandidate = true
      }
    }
    if (n.gaussianRegion && !n.gaussianRegion.factor) hasRegionalGaussianCandidate = true
    if (n.effects.some(effect => effect.visible && (effect.kind === 'blur' || effect.kind === 'shadow' ||
        effect.kind === 'inner-shadow' || effect.kind === 'background-blur') && effect.radius > 0)) hasCanvasGaussianNode = true
    if (n.effects.some(effect => effect.visible && effect.kind === 'texture' && !!effect.texture && !effect.texture.noise))
      hasProceduralTexture = true
    paths.push(n.fill)
    for (const s of n.strokes) paths.push(s.path)
    const field = n.sourceFilterField
    if (field) for (const f of [field, ...(field.additional ?? [])]) for (const m of f.masks) paths.push(m.path)
  }
  const scan: SceneEffectScan = { paths, maskedImageGroup, hasReducedGaussian, hasSoftEffects, hasSourceFilters,
    hasVariableGradientBlurSketch, hasVariableGradientBlurBackdrop, hasRegionalGaussianCandidate,
    hasVisibleGaussianBlur, hasGaussianPrefixDemand, hasCanvasGaussianNode, hasProceduralTexture }
  scans.set(scene, scan)
  return scan
}
