/** Synthetic CPU-only benchmark for compiledFilterColumnSupport().
 * Compares the previous node scan with the current bound-plan fast path.
 * It is not an Electron/GPU frame-time or physical FPS measurement. */
import { exactBlendLattice } from '../src/kernel/gpu/effect-region'
import { fullSampleCoverage, HORIZONTAL_FILTER_CACHE_BYTES } from '../src/kernel/gpu/horizontal-filter-cache'
import { bindScenePlan, sceneScale } from '../src/kernel/gpu/scene-index'
import { intersect, type GpuNode, type GpuScene } from '../src/kernel/gpu/types'
import { compiledFilterColumnSupport, type FilterColumnSupport } from '../src/kernel/filter-tile-order'
import type { RasterTile } from '../src/kernel/tile-cache'

function legacyCompiledFilterColumnSupport(scene: GpuScene, tile: RasterTile): FilterColumnSupport | undefined {
  if (scene.floatCompositing && scene.coherentSamples === false && !scene.colorManagement &&
      !scene.interactionRetained && !scene.softwareRaster && !scene.resolve && !scene.presentation &&
      scene.view.zoom === tile.zoom) {
    for (const node of Object.values(scene.nodes)) {
      const gaussian = node.gaussianRegion
      if (gaussian && gaussian.factor === undefined && gaussian.radii[0] > 512 &&
          node.fills.length === 1 && node.fills[0].kind === 'image')
        return { sourceScale: 1, sourceRows: gaussian.source.h }
    }
  }
  const bounded = typeof scene.displayFilterRadiusLimit === 'number' &&
    Number.isFinite(scene.displayFilterRadiusLimit) && scene.displayFilterRadiusLimit > 0 && scene.displayFilterRadiusLimit <= 32
  if (!scene.floatCompositing || !scene.coherentSamples || !scene.integratedBlur || scene.displayFilters && !bounded ||
      scene.interactionRetained || scene.softwareRaster || !exactBlendLattice([scene.extent])) return
  const sourceScale = scene.view.zoom / tile.zoom
  if (sourceScale !== 1 && sourceScale !== 2) return
  for (const n of Object.values(scene.nodes)) {
    if (n.opacity <= 0 || n.children.length || n.passthrough || n.clip || n.mask || n.maskId ||
        n.strokes.length || n.previewSource || !n.fill.area || !n.fill.count) continue
    const effects = n.effects.filter(effect => effect.visible), fills = n.fills.filter(paint => paint.visible)
    if (effects.length !== 1 || effects[0].kind !== 'blur' || effects[0].gradientBlur ||
        fills.length !== 1 || fills[0].kind !== 'image' || !fills[0].image ||
        fills[0].blend !== 'normal' || fills[0].opacity !== 1 ||
        n.fills.some(paint => paint.kind !== 'image' && paint.kind !== 'solid')) continue
    const radius = effects[0].radius * sceneScale(n.matrix)
    if (!(radius >= 64 && radius <= 2048)) continue
    const output = intersect(n.rect, scene.extent)
    if (output.x !== scene.extent.x || output.y !== scene.extent.y ||
        output.w !== scene.extent.w || output.h !== scene.extent.h) continue
    const reach = Math.ceil(radius) + 1
    const input = intersect(n.rect, { x: output.x - reach, y: output.y - reach,
      w: output.w + 2 * reach, h: output.h + 2 * reach })
    if (!exactBlendLattice([input]) || input.w > 8192 || input.h > 8192 ||
        output.w * input.h * 16 > HORIZONTAL_FILTER_CACHE_BYTES ||
        !fullSampleCoverage(n.fill, scene.curves, input)) continue
    return { sourceScale, sourceRows: input.h }
  }
}

const COUNT = 9403
function fillerNodes(count: number) {
  const nodes: Record<string, GpuNode> = {}
  for (let i = 0; i < count; i++) {
    nodes['n' + i] = {
      id: 'n' + i, kind: 'rectangle', name: 'n' + i, rect: { x: 0, y: 0, w: 16, h: 16 },
      matrix: [1, 0, 0, 1, 0, 0], inverse: [1, 0, 0, 1, 0, 0], size: [16, 16], opacity: 1, blend: 'normal',
      children: [], strokes: [], fill: { rect: { x: 0, y: 0, w: 16, h: 16 }, count: 1, first: 0, sampleCount: 0, rule: 'nonzero', area: { first: 0, count: 0 } },
      fills: [{ id: 'f', kind: 'solid', visible: true, blend: 'normal', opacity: 1, color: '#ffffff' }], effects: [],
    } as unknown as GpuNode
  }
  return nodes
}
function filterNodes(count: number, radius: number) {
  const rect = { x: -100, y: -100, w: 256, h: 256 }, rows = rect.h * 4, header = 1 + rows
  const curves = new Float32Array((header + rows * 3) * 4)
  curves.set([3, 1, rect.w, rect.h])
  for (let row = 0; row < rows; row++) {
    curves.set([header + row * 3, 1, 0, 0], 4 + row * 4)
    curves.set([0, rect.w, 0, 0], (header + row * 3) * 4)
  }
  const nodes = fillerNodes(count)
  const id = 'n' + (count - 1)
  nodes[id] = {
    id, rect, matrix: [1, 0, 0, 1, 0, 0], inverse: [1, 0, 0, 1, 0, 0], size: [256, 256], opacity: 1, blend: 'normal',
    children: [], strokes: [],
    fill: { rect, count: 3, first: 0, sampleCount: 4, rule: 'nonzero', area: { first: 0, count: curves.length / 4 } },
    fills: [{ id: 'p', kind: 'image', image: 'data:image/png;base64,eA==', visible: true, blend: 'normal', opacity: 1, color: '#000000' }],
    effects: [{ kind: 'blur', visible: true, radius }],
  } as unknown as GpuNode
  return { nodes, curves }
}
function scene(nodes: Record<string, GpuNode>, curves: Float32Array, extent: { x: number; y: number; w: number; h: number }): GpuScene {
  return {
    version: 7, width: 2560, height: 2048, extent, roots: ['n0'], background: '#ffffff', transparent: false, grid: false,
    floatCompositing: true, integratedBlur: true, coherentSamples: true, view: { x: 0, y: 0, zoom: 1 }, nodes, curves,
  } as unknown as GpuScene
}
function bind(input: GpuScene, features: number) {
  bindScenePlan(input, {
    version: 1, nodes: Object.keys(input.nodes), roots: input.roots, parents: [], rootFor: [],
    unknownEffectSubtrees: [], imageUses: [], features,
  })
  return input
}
function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}
function measure(fn: (scene: GpuScene, tile: RasterTile) => FilterColumnSupport | undefined, input: GpuScene, tile: RasterTile, calls: number) {
  const started = performance.now()
  let result: FilterColumnSupport | undefined
  for (let i = 0; i < calls; i++) result = fn(input, tile)
  return { ms: (performance.now() - started) / calls, result }
}

const tile: RasterTile = { key: 'tile', x: 0, y: 0, width: 514, height: 514, zoom: 1 }
const fullExtent = { x: 0, y: 0, w: 2560, h: 2048 }
const filtered = filterNodes(COUNT, 64)
const small = filterNodes(COUNT, 16)
const cases: { name: string; scene: GpuScene; calls: number }[] = [
  { name: 'unbound-no-filter-fallback', scene: scene(fillerNodes(COUNT), new Float32Array(0), fullExtent), calls: 120 },
  { name: 'bound-no-filter', scene: bind(scene(fillerNodes(COUNT), new Float32Array(0), fullExtent), 0), calls: 20000 },
  { name: 'bound-filter-qualifying', scene: bind(scene(filtered.nodes, filtered.curves, { x: 0, y: 0, w: 8, h: 8 }), 2 | 4), calls: 120 },
  { name: 'bound-filter-below-radius', scene: bind(scene(small.nodes, small.curves, { x: 0, y: 0, w: 8, h: 8 }), 2), calls: 20000 },
]
for (const entry of cases) {
  for (let i = 0; i < 20; i++) {
    legacyCompiledFilterColumnSupport(entry.scene, tile)
    compiledFilterColumnSupport(entry.scene, tile)
  }
  const legacy: number[] = [], current: number[] = []
  let oldResult: FilterColumnSupport | undefined, newResult: FilterColumnSupport | undefined
  for (let round = 0; round < 9; round++) {
    const order = round % 2 === 0 ? ['old', 'new'] as const : ['new', 'old'] as const
    for (const which of order) {
      if (which === 'old') {
        const run = measure(legacyCompiledFilterColumnSupport, entry.scene, tile, entry.calls)
        legacy.push(run.ms); oldResult = run.result
      } else {
        const run = measure(compiledFilterColumnSupport, entry.scene, tile, entry.calls)
        current.push(run.ms); newResult = run.result
      }
    }
  }
  if (JSON.stringify(oldResult) !== JSON.stringify(newResult)) throw new Error(`result mismatch: ${entry.name}`)
  const oldMs = median(legacy), newMs = median(current)
  console.log(JSON.stringify({
    case: entry.name, nodes: COUNT, rounds: 9, callsPerSample: entry.calls,
    legacyMs: +oldMs.toFixed(5), currentMs: +newMs.toFixed(5),
    ratio: +(oldMs / Math.max(newMs, 1e-9)).toFixed(1), result: newResult ?? null,
    scope: 'synthetic CPU microbenchmark; not Electron/GPU frame time',
  }))
}
