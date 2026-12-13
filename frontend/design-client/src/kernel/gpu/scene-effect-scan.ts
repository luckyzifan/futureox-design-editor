import type { GpuScene, PathMesh } from './types'
import { gaussianPrefixDemand } from './gaussian-selection'
import { isImmutablePacketNodeTable } from './scene-packet'

/** Device policy and live scene-level paint stay in prepareScene. */
type SceneEffectScan = Readonly<{
  /** Fill, stroke and source-filter mask paths in node enumeration order. */
  paths: readonly PathMesh[]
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
}>

const scans = new WeakMap<GpuScene['nodes'], SceneEffectScan>()

export function sceneEffectScan(scene: GpuScene, checkMaskedBitmap: boolean): SceneEffectScan {
  const nodes = scene.nodes
  const reusable = isImmutablePacketNodeTable(nodes)
  if (reusable) {
    const memo = scans.get(nodes)
    if (memo) return memo
  }
  // A reusable table serves both device configurations. Translated and
  // caller-owned tables can be edited, including shallowly frozen wrappers.
  const inspectMasks = reusable || checkMaskedBitmap
  let maskedImageGroup = false, hasReducedGaussian = false, hasSoftEffects = false,
    hasSourceFilters = false, hasVariableGradientBlurSketch = false,
    hasVariableGradientBlurBackdrop = false, hasRegionalGaussianCandidate = false,
    hasVisibleGaussianBlur = false, hasGaussianPrefixDemand = false,
    hasCanvasGaussianNode = false, hasProceduralTexture = false
  const paths: PathMesh[] = []
  for (const n of Object.values(nodes)) {
    if (inspectMasks && !maskedImageGroup && n.maskId)
      maskedImageGroup = n.children.some(id => nodes[id]?.fills.some(fill => fill.visible && fill.kind === 'image'))
    hasReducedGaussian ||= n.gaussianRegion?.factor !== undefined
    hasSourceFilters ||= !!n.sourceFilterField
    let visibleGaussian = false
    for (const effect of n.effects) {
      if (!effect.visible) continue
      if (effect.radius > 0) {
        hasSoftEffects = true
        if (effect.kind === 'blur' || effect.kind === 'shadow' || effect.kind === 'inner-shadow' ||
            effect.kind === 'background-blur') hasCanvasGaussianNode = true
      }
      if (effect.gradientBlur) {
        if (effect.gradientBlur.sketch) hasVariableGradientBlurSketch = true
        if (effect.kind === 'background-blur' || effect.kind === 'blur') hasVariableGradientBlurBackdrop = true
      }
      if (effect.kind === 'gaussian-blur') {
        visibleGaussian = true
        hasVisibleGaussianBlur = true
        if (n.analyticRegion) hasRegionalGaussianCandidate = true
      }
      if (effect.kind === 'texture' && effect.texture && !effect.texture.noise) hasProceduralTexture = true
    }
    if (visibleGaussian) hasGaussianPrefixDemand ||= gaussianPrefixDemand(n)
    if (n.gaussianRegion && !n.gaussianRegion.factor) hasRegionalGaussianCandidate = true
    paths.push(n.fill)
    for (const s of n.strokes) paths.push(s.path)
    const field = n.sourceFilterField
    if (field) for (const f of [field, ...(field.additional ?? [])]) for (const m of f.masks) paths.push(m.path)
  }
  const scan: SceneEffectScan = { paths, maskedImageGroup, hasReducedGaussian, hasSoftEffects, hasSourceFilters,
    hasVariableGradientBlurSketch, hasVariableGradientBlurBackdrop, hasRegionalGaussianCandidate,
    hasVisibleGaussianBlur, hasGaussianPrefixDemand, hasCanvasGaussianNode, hasProceduralTexture }
  if (reusable) {
    Object.freeze(paths)
    scans.set(nodes, Object.freeze(scan))
  }
  return scan
}
