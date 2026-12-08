import type { GpuNode, GpuScene, PathMesh } from './types'
import { rebindSceneIndex } from './scene-index'
import { sameCompiledSource, sameSourceSemantics } from './source-identity'

const encode = (value: unknown) => JSON.stringify(value, (_key, v) => Object.is(v, -0) ? '-0' : v)
const bits = (input: number[] | Float32Array) => {
  const array = input instanceof Float32Array ? input : new Float32Array(input)
  return new Uint32Array(array.buffer, array.byteOffset, array.length)
}
function pathEqual(a: PathMesh, b: PathMesh, old: { curves: Uint32Array; vertices: Uint32Array }, next: typeof old) {
  const span = (p: PathMesh, data: typeof old) => p.area
    ? data.curves.subarray(p.area.first * 4, (p.area.first + p.area.count) * 4)
    : p.analytic ? data.curves.subarray(p.analytic.first * 4, p.analytic.first * 4 + p.analytic.count * 16)
      : data.vertices.subarray(p.first * 2, (p.first + p.count) * 2)
  const aa = span(a, old), bb = span(b, next)
  return aa.length === bb.length && aa.every((value, i) => value === bb[i])
}
/** Preserve only bit-identical isolated paint sources after an exact compile.
 * Device coverage for moved nodes is rebuilt by Rust; no raster translation,
 * coordinate quantization or alpha ramp participates in this proof. */
export function reuseExactSceneSources(previous: GpuScene, next: GpuScene, translatedNodes?: ReadonlySet<string>): GpuScene {
  if(previous.interactionLease!==next.interactionLease)return next
  const policy = (s: GpuScene) => {
    const { nodes: _nodes, vertices: _vertices, curves: _curves, interactionWindow: _window,
      interactionContentWindow, queuedClippedMotion, gestureSoftEffects, skipInteractionCacheFill, ...rest } = s
    // Stationary isolated sources never depend on moving-selection soft-effect
    // toggles or cache-fill hints. Moving nodes are already marked previewDynamic.
    if (!(s.nativeInteraction && s.interactionRetained)) {
      Object.assign(rest, { gestureSoftEffects, skipInteractionCacheFill })
    }
    // The cached source is rendered across its complete compiled rect.
    // The presentation demand and submission pacing are not paint inputs.
    const sourceDemand = import.meta.env.VITE_DESIGN_ANALYTIC_POSE_DEMAND !== '0' && s.coherentSamples === false &&
      s.nativeInteraction && s.interactionRetained && s.interactionLocalFootprint
    if (!sourceDemand) Object.assign(rest, { interactionContentWindow, queuedClippedMotion })
    return encode(Object.keys(rest).sort().flatMap(key => {
      const value = rest[key as keyof typeof rest]
      return value === undefined ? [] : [[key, value]]
    }))
  }
  if (policy(previous) !== policy(next)) return next
  const old = { curves: bits(previous.curves || []), vertices: bits(previous.vertices) }
  const fresh = { curves: bits(next.curves || []), vertices: bits(next.vertices) }
  const comparePrograms = import.meta.env.VITE_DESIGN_ANALYTIC_POSE_DEMAND !== '0' &&
    previous.nativeInteraction && next.nativeInteraction && previous.interactionLocalFootprint &&
    next.interactionLocalFootprint && next.coherentSamples === false
  const softEffectsChanged = Boolean(previous.gestureSoftEffects) !== Boolean(next.gestureSoftEffects)
  const softSelection = softEffectsChanged && next.interactionSelection?.length
    ? new Set(next.interactionSelection) : undefined
  let nodes=next.nodes
  for (const [id,n] of Object.entries(next.nodes)) {
    const before = previous.nodes[id]
    // The frame context already shared this exact immutable compiled node.
    if (!before || n.previewDynamic || n.captureReplay || n.textureReplay || softSelection?.has(id)) continue
    const source=before.previewSource||before
    if(n===source)continue
    const certified=sameCompiledSource(source,n,previous,next)
    // A new native program receipt does not imply different pixels. Reuse
    // with different receipts only after checking semantics and every word.
    if (certified === false && !comparePrograms) continue
    if(certified!==true&&!sameSourceSemantics(source,n)) continue
    // Only the validated native transform entry may supply this closure. Rust
    // retained all other prepared paths/programs at this identical camera and
    // guard. A generic recompile still compares the complete program bits.
    const provenUnchanged = certified===true || certified!==false && translatedNodes && !translatedNodes.has(id)
    if (!provenUnchanged && (!pathEqual(before.fill, n.fill, old, fresh) ||
      !n.strokes.every((s, i) => pathEqual(before.strokes[i].path, s.path, old, fresh)))) continue
    if(n===source)continue
    if(nodes===next.nodes)nodes={...next.nodes}
    nodes[id] = { ...n, previewSource: before.previewSource || before }
  }
  if(nodes===next.nodes)return next
  const result = { ...next, nodes }
  rebindSceneIndex(next,result)
  return result
}
