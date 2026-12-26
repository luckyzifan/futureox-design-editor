import type { GpuScene, PathMesh } from './types'
import { gaussianPrefixDemand } from './gaussian-selection'
import { isImmutablePacketNodeTable } from './scene-packet'
import { backdropEffect } from '../render-dependency'
import { containsRect } from './renderer-surface-math'
import { sceneScale } from './scene-index'
import { TILE_SIDE } from '../tile-cache'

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
  /** At least one node qualifies for constant-coverage fast-path evaluation. */
  hasConstantCoverageCandidate: boolean
  /** At least one node carries an analyticRegion. */
  hasAnalyticRegion: boolean
  /** Max `effect.radius * sceneScale(node.matrix)` across visible shadow effects. */
  maxShadowScaledRadius: number
  /** Max `effect.radius * sceneScale(node.matrix)` across visible shadow/inner-shadow/blur/background-blur effects. */
  maxBoxEffectScaledRadius: number
}>

const scans = new WeakMap<GpuScene['nodes'], SceneEffectScan>()

/** The scene-wide maximum can come from a blur wider than an entire tile.
 * It does not prove that any drawn pass needs a prefix. On a cold device
 * use the existing exact reducer for these tiles. Warm prefixes still work. */
export function deferTileBoxPrefix(coldPrograms: boolean, scene: GpuScene, scan: SceneEffectScan): boolean {
  const output = scene.output
  return coldPrograms && !!output && !scene.interactionRetained && !scene.integratedBlur &&
    !scan.hasAnalyticRegion && scan.maxShadowScaledRadius === 0 &&
    Math.max(output.w, output.h) <= TILE_SIDE + 2 && scan.maxBoxEffectScaledRadius >= TILE_SIDE
}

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
    hasCanvasGaussianNode = false, hasProceduralTexture = false,
    hasConstantCoverageCandidate = false, hasAnalyticRegion = false,
    maxShadowScaledRadius = 0, maxBoxEffectScaledRadius = 0
  const paths: PathMesh[] = []
  for (const id in nodes) {
    if (!Object.hasOwn(nodes, id)) continue
    const n = nodes[id]!
    if (inspectMasks && !maskedImageGroup && n.maskId)
      maskedImageGroup = n.children.some(childId => nodes[childId]?.fills.some(fill => fill.visible && fill.kind === 'image'))
    hasReducedGaussian ||= n.gaussianRegion?.factor !== undefined
    hasSourceFilters ||= !!n.sourceFilterField
    if (n.analyticRegion) hasAnalyticRegion = true
    if (!hasConstantCoverageCandidate &&
        (n.opaqueCoverage || n.fill.sampleCount === 4 && containsRect(n.fill.opaqueRect, n.rect) && containsRect(n.fill.rect, n.rect)) &&
        (n.clip || n.fills.some(p => p.visible) || n.strokes.some(s => s.align !== 'center') || !!backdropEffect(n.effects))) {
      hasConstantCoverageCandidate = true
    }
    let visibleGaussian = false
    let nodeScale = -1
    for (const effect of n.effects) {
      if (!effect.visible) continue
      const isBoxKind = effect.kind === 'shadow' || effect.kind === 'inner-shadow' ||
        effect.kind === 'blur' || effect.kind === 'background-blur'
      if (isBoxKind) {
        if (nodeScale < 0) nodeScale = sceneScale(n.matrix)
        const scaled = effect.radius * nodeScale
        if (scaled > maxBoxEffectScaledRadius) maxBoxEffectScaledRadius = scaled
        if (effect.kind === 'shadow' && scaled > maxShadowScaledRadius) maxShadowScaledRadius = scaled
      }
      if (effect.radius > 0) {
        hasSoftEffects = true
        if (isBoxKind) hasCanvasGaussianNode = true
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
    if (field) {
      for (const m of field.masks) paths.push(m.path)
      if (field.additional) {
        for (const extra of field.additional) for (const m of extra.masks) paths.push(m.path)
      }
    }
  }
  const scan: SceneEffectScan = { paths, maskedImageGroup, hasReducedGaussian, hasSoftEffects, hasSourceFilters,
    hasVariableGradientBlurSketch, hasVariableGradientBlurBackdrop, hasRegionalGaussianCandidate,
    hasVisibleGaussianBlur, hasGaussianPrefixDemand, hasCanvasGaussianNode, hasProceduralTexture,
    hasConstantCoverageCandidate, hasAnalyticRegion, maxShadowScaledRadius, maxBoxEffectScaledRadius }
  if (reusable) {
    Object.freeze(paths)
    scans.set(nodes, Object.freeze(scan))
  }
  return scan
}
