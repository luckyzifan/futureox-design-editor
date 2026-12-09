import { afterEach, expect, test, vi } from 'vitest'
import { WebGpuDriver } from './webgpu'
import type { Effect } from '../../model'
import type { GpuNode, GpuScene, PathMesh, SourceFilterField } from './types'
import { gaussianPrefixDemand } from './gaussian-selection'
import { resetSceneEffectScanCount, sceneEffectScan, sceneEffectScanCount } from './scene-effect-scan'

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

const path = (over: Partial<PathMesh> = {}): PathMesh =>
  ({ rect: { x: 0, y: 0, w: 8, h: 8 }, first: 0, count: 0, rule: 'nonzero', ...over })
const effect = (over: Partial<Effect>): Effect =>
  ({ id: 'e', kind: 'blur', visible: true, radius: 8, x: 0, y: 0, spread: 0, color: '#000000', opacity: 1, amount: 0, ...over } as Effect)
const node = (over: Partial<GpuNode> = {}): GpuNode => ({
  id: 'n', rect: { x: 0, y: 0, w: 64, h: 64 }, matrix: [1, 0, 0, 1, 0, 0], inverse: [1, 0, 0, 1, 0, 0],
  size: [64, 64], mask: false, clip: false, opacity: 1, blend: 'normal', fill: path(), fills: [],
  strokes: [], children: [], effects: [], ...over,
} as GpuNode)
const scene = (nodes: Record<string, GpuNode>, over: Record<string, unknown> = {}): GpuScene =>
  ({ nodes, version: 8, width: 100, height: 100, view: { x: 0, y: 0, zoom: 1 }, roots: Object.keys(nodes),
    extent: { x: 0, y: 0, w: 100, h: 100 }, canvasBlurApproximation: true, integratedBlur: false, ...over } as unknown as GpuScene)

type Device = { managed: boolean; gaussianAutoEnabled: boolean; canvasBlurRequested: boolean; hdr: boolean; displayMath: boolean; canWarmSmallBox: boolean }
const devices: Device[] = [
  { managed: true, gaussianAutoEnabled: true, canvasBlurRequested: true, hdr: false, displayMath: false, canWarmSmallBox: true },
  { managed: true, gaussianAutoEnabled: true, canvasBlurRequested: true, hdr: true, displayMath: false, canWarmSmallBox: true },
  { managed: false, gaussianAutoEnabled: true, canvasBlurRequested: false, hdr: false, displayMath: false, canWarmSmallBox: false },
  { managed: true, gaussianAutoEnabled: false, canvasBlurRequested: true, hdr: false, displayMath: true, canWarmSmallBox: false },
]

/** Reference transcription of the historical inline prepareScene aggregation
 * (webgpu.ts before the memoized scan): one full pass per call, device gates
 * applied exactly as the original per-node statements did. */
function baselineScan(scene: GpuScene, device: Device) {
  let maskedBitmap = false
  let hasReducedGaussian = false, hasSoftEffects = false, hasSourceFilters = false
  let hasVariableFilter = false
  let fullDensityRegionalGaussian = false
  let gaussianPrefixRequested = false
  let requiresExactBoxFilters = false
  let canvasGaussianRequested = false
  let canvasTextureRequested = false
  const paths = Object.values(scene.nodes).flatMap(n => {
    if (device.canWarmSmallBox && !maskedBitmap && n.maskId)
      maskedBitmap = n.children.some(id => scene.nodes[id]?.fills.some(fill => fill.visible && fill.kind === 'image'))
    hasReducedGaussian ||= n.gaussianRegion?.factor !== undefined
    hasSoftEffects ||= n.effects.some(effect => effect.visible && effect.radius > 0)
    hasSourceFilters ||= !!n.sourceFilterField
    hasVariableFilter ||= n.effects.some(effect => effect.visible && effect.gradientBlur &&
      (effect.gradientBlur.sketch || !device.managed && effect.kind === 'background-blur'))
    if ((n.gaussianRegion && !n.gaussianRegion.factor || n.analyticRegion &&
        n.effects.some(effect => effect.visible && effect.kind === 'gaussian-blur')) &&
        (scene.colorManagement?.documentSpace === 'srgb' || scene.colorManagement == null) &&
        device.gaussianAutoEnabled && device.canvasBlurRequested && !device.hdr && !device.displayMath) {
      fullDensityRegionalGaussian = true
      gaussianPrefixRequested = true
    }
    if (device.gaussianAutoEnabled && device.canvasBlurRequested && gaussianPrefixDemand(n)) gaussianPrefixRequested = true
    if (n.effects.some(effect => effect.visible && effect.kind === 'gaussian-blur')) requiresExactBoxFilters = true
    if (import.meta.env.VITE_DESIGN_CANVAS_GAUSSIAN_2PASS === '1' && !scene.integratedBlur && device.canvasBlurRequested && n.effects.some(effect =>
        effect.visible && (effect.kind === 'blur' || effect.kind === 'shadow' || effect.kind === 'inner-shadow' || effect.kind === 'background-blur') && effect.radius > 0)) {
      canvasGaussianRequested = true
    }
    if (import.meta.env.VITE_DESIGN_CANVAS_TEXTURE_PROCEDURAL === '1' && device.canvasBlurRequested && n.effects.some(effect =>
        effect.visible && effect.kind === 'texture' && !!effect.texture && !effect.texture.noise)) canvasTextureRequested = true
    const field = n.sourceFilterField
    const filterMasks = field ? [field, ...(field.additional ?? [])].flatMap(f => f.masks.map(m => m.path)) : []
    return [n.fill, ...n.strokes.map(s => s.path), ...filterMasks]
  }).concat(Object.values(scene.shadowSpreadPaths ?? {}))
  return { maskedBitmap, hasReducedGaussian, hasSoftEffects, hasSourceFilters, hasVariableFilter,
    fullDensityRegionalGaussian, gaussianPrefixRequested, requiresExactBoxFilters, canvasGaussianRequested, canvasTextureRequested, paths }
}

/** Mirrors the derive block now in WebGpuDriver.prepareScene. */
function deriveFromScan(s: GpuScene, device: Device) {
  const scan = sceneEffectScan(s)
  const regionalGaussianGate = (s.colorManagement?.documentSpace === 'srgb' || s.colorManagement == null) &&
    device.gaussianAutoEnabled && device.canvasBlurRequested && !device.hdr && !device.displayMath
  const fullDensityRegionalGaussian = scan.hasRegionalGaussianCandidate && regionalGaussianGate
  return {
    maskedBitmap: device.canWarmSmallBox && scan.maskedImageGroup,
    hasReducedGaussian: scan.hasReducedGaussian,
    hasSoftEffects: scan.hasSoftEffects,
    hasSourceFilters: scan.hasSourceFilters,
    hasVariableFilter: scan.hasVariableGradientBlurSketch || !device.managed && scan.hasVariableGradientBlurBackdrop,
    fullDensityRegionalGaussian,
    gaussianPrefixRequested: fullDensityRegionalGaussian ||
      device.gaussianAutoEnabled && device.canvasBlurRequested && scan.hasGaussianPrefixDemand,
    requiresExactBoxFilters: scan.hasVisibleGaussianBlur,
    canvasGaussianRequested: import.meta.env.VITE_DESIGN_CANVAS_GAUSSIAN_2PASS === '1' && !s.integratedBlur &&
      device.canvasBlurRequested && scan.hasCanvasGaussianNode,
    canvasTextureRequested: import.meta.env.VITE_DESIGN_CANVAS_TEXTURE_PROCEDURAL === '1' &&
      device.canvasBlurRequested && scan.hasProceduralTexture,
    paths: scan.paths.concat(Object.values(s.shadowSpreadPaths ?? {})),
  }
}

const sourceField = (masks: number, additional = 0): SourceFilterField => ({
  factor: 1, effectIndex: 0, sharpHalo: 0, radius: 8, gaussian: true,
  input: { x: 0, y: 0, w: 8, h: 8 }, output: { x: 0, y: 0, w: 8, h: 8 },
  masks: Array.from({ length: masks }, () => ({ path: path({ first: 7 }), opacity: 1 })),
  ...(additional ? { additional: [sourceField(masks)] } : {}),
})

function matrixScenes(): GpuScene[] {
  return [
    scene({ a: node() }),
    scene({ a: node({ effects: [effect({ kind: 'blur', radius: 12 })] }) }),
    scene({ a: node({ effects: [effect({ kind: 'blur', radius: 12, visible: false })] }) }),
    scene({ a: node({ effects: [effect({ kind: 'gaussian-blur', radius: 4 })] }) }),
    scene({ a: node({ effects: [effect({ kind: 'gaussian-blur', radius: 4, visible: false })] }) }),
    scene({ a: node({ analyticRegion: { output: { x: 0, y: 0, w: 1, h: 1 }, effects: [] },
      effects: [effect({ kind: 'gaussian-blur', radius: 4 })] }) }),
    scene({ a: node({ gaussianRegion: { source: { x: 0, y: 0, w: 1, h: 1 }, output: { x: 0, y: 0, w: 2, h: 2 }, radii: [8, 8, 8] } }) }),
    scene({ a: node({ gaussianRegion: { source: { x: 0, y: 0, w: 1, h: 1 }, output: { x: 0, y: 0, w: 2, h: 2 }, radii: [8, 8, 8], factor: 4 } }) }),
    scene({ a: node({ rect: { x: 0, y: 0, w: 128, h: 128 }, effects: [effect({ kind: 'gaussian-blur', radius: 40 })] }) }),
    scene({ a: node({ effects: [effect({ kind: 'background-blur', radius: 8, gradientBlur: { start: [0, 0], end: [1, 1], startCount: 2, endCount: 2, smooth: true } })] }) }),
    scene({ a: node({ effects: [effect({ kind: 'background-blur', radius: 8, gradientBlur: { start: [0, 0], end: [1, 1], startCount: 2, endCount: 2, smooth: true, sketch: { shape: 'linear', ellipse: 1, stops: [] } } })] }) }),
    scene({ a: node({ effects: [effect({ kind: 'texture', radius: 0, texture: { noiseSize: [2, 2], clipToShape: true } })] }) }),
    scene({ a: node({ effects: [effect({ kind: 'texture', radius: 0, texture: { noiseSize: [2, 2], clipToShape: true, noise: 'figma' } })] }) }),
    scene({ a: node({ effects: [effect({ kind: 'shadow', radius: 6 }), effect({ kind: 'inner-shadow', radius: 6 }), effect({ kind: 'background-blur', radius: 6 })] }) }),
    scene({ a: node({ sourceFilterField: sourceField(2) as GpuNode['sourceFilterField'], strokes: [{ path: path({ first: 3 }), paint: {} as GpuNode['fills'][number], align: 'center' }] }) }),
    scene({ a: node({ sourceFilterField: sourceField(1, 1) as GpuNode['sourceFilterField'] }) }),
    scene({ a: node({ maskId: 'm' }), m: node({ fills: [{ kind: 'image', visible: true } as GpuNode['fills'][number]] }) }),
    scene({ a: node({ maskId: 'm' }), m: node({ fills: [{ kind: 'image', visible: false } as GpuNode['fills'][number]] }) }),
    scene({ a: node({ maskId: 'm' }), m: node({ fills: [{ kind: 'solid', visible: true } as GpuNode['fills'][number]] }) }),
    scene({ a: node() }, { shadowSpreadPaths: { s: path({ first: 9 }) } }),
    scene({ a: node() }, { colorManagement: { documentSpace: 'srgb' }, integratedBlur: true }),
    scene({ a: node() }, { colorManagement: { documentSpace: 'display-p3' } }),
  ]
}

test('the memoized scan equals the historical inline aggregation for every scene and device gate', () => {
  for (const s of matrixScenes()) for (const device of devices) {
    const baseline = baselineScan(s, device)
    const derived = deriveFromScan(s, device)
    expect(derived).toStrictEqual(baseline)
  }
})

test('opt-in env flips stay live through the memoized derive', () => {
  vi.stubEnv('VITE_DESIGN_CANVAS_GAUSSIAN_2PASS', '1')
  vi.stubEnv('VITE_DESIGN_CANVAS_TEXTURE_PROCEDURAL', '1')
  const s = scene({ a: node({ effects: [effect({ kind: 'blur', radius: 10 }), effect({ kind: 'texture', radius: 0, texture: { noiseSize: [2, 2], clipToShape: true } })] }) })
  for (const device of devices) expect(deriveFromScan(s, device)).toStrictEqual(baselineScan(s, device))
})

test('the same scene scans once; scene-level in-place assignments and repeat scans reuse the memo', () => {
  resetSceneEffectScanCount()
  const s = scene({ a: node({ effects: [effect({ kind: 'blur', radius: 4 })] }) })
  const first = sceneEffectScan(s)
  expect(sceneEffectScanCount()).toBe(1)
  // The production render-worker assigns scene-level presentation fields
  // (floatCompositing, interactionRetained, sourceDetailTile, ...) in place
  // between preparations; none of them participate in the node scan.
  Object.assign(s, { floatCompositing: true, interactionRetained: true, sourceDetailTile: true })
  expect(sceneEffectScan(s)).toBe(first)
  expect(sceneEffectScan(s)).toBe(first)
  expect(sceneEffectScanCount()).toBe(1)
})

test('copy-on-write node tables rescan and never leak stale aggregates into the original scene', () => {
  resetSceneEffectScanCount()
  const base = scene({ a: node() })
  const before = sceneEffectScan(base)
  expect(before.paths).toHaveLength(1)
  expect(before.hasVisibleGaussianBlur).toBe(false)
  // translatePreviewOffsets/preparePreviewSelection pattern: rebuild the table,
  // replace the moved/edited node, publish a new scene object.
  const translated = scene({ ...base.nodes, a: node({ effects: [effect({ kind: 'gaussian-blur', radius: 8 })] }) })
  const after = sceneEffectScan(translated)
  expect(sceneEffectScanCount()).toBe(2)
  expect(after.hasVisibleGaussianBlur).toBe(true)
  expect(before.hasVisibleGaussianBlur).toBe(false)
  expect(sceneEffectScan(base)).toBe(before)
  expect(sceneEffectScanCount()).toBe(2)
})

function fixture() {
  vi.stubGlobal('OffscreenCanvas', class {})
  const driver = new WebGpuDriver(true), raw = driver as any
  Object.assign(raw, { displayImageBaseSource: 'test-only source placeholder; WGSL is separately checked on Metal',
    device: { features: new Set(), createShaderModule: (d: unknown) => d, createPipelineLayout: () => ({}),
      createRenderPipelineAsync: vi.fn(async (d: unknown) => d),
      pushErrorScope: vi.fn(), popErrorScope: vi.fn(async () => null) },
    layout: {}, pipelines: { prepare: async () => undefined, register() {} }, blank: { resource: {} },
    modePipelines: new Map([[12, {}]]),
    closeOver() {}, bind: () => ({ group: {}, offsets: [] }), bindingCache: { view: () => ({}) },
    encoder: { beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }) },
  })
  return { driver, raw }
}

const derivedDriverFlags = (driver: ReturnType<typeof fixture>['raw']) => ({
  fullDensityRegionalGaussian: driver.fullDensityRegionalGaussian,
  gaussianPrefixRequested: driver.gaussianPrefixRequested,
  requiresExactBoxFilters: driver.requiresExactBoxFilters,
  canvasGaussianRequested: driver.canvasGaussianRequested,
  canvasTextureRequested: driver.canvasTextureRequested,
  variableFilterRequested: driver.variableFilterRequested,
  scenePrograms: driver.scenePrograms,
})

test('repeated prepareScene on one scene derives identical flags with a single scan', async () => {
  const { driver, raw } = fixture()
  const s = scene({ a: node({ effects: [effect({ kind: 'gaussian-blur', radius: 40 })] }) })
  resetSceneEffectScanCount()
  await driver.prepareScene(s, true)
  const first = derivedDriverFlags(raw)
  expect(sceneEffectScanCount()).toBe(1)
  await driver.prepareScene(s, true)
  expect(derivedDriverFlags(raw)).toStrictEqual(first)
  expect(raw.requiresExactBoxFilters).toBe(true)
  expect(sceneEffectScanCount()).toBe(1)
})

test('a distinct equal-content scene rescans and derives the same flags as the memo hit', async () => {
  const { driver, raw } = fixture()
  const s = scene({ a: node({ rect: { x: 0, y: 0, w: 128, h: 128 }, effects: [effect({ kind: 'gaussian-blur', radius: 40 })] }),
    b: node({ effects: [effect({ kind: 'background-blur', radius: 8, gradientBlur: { start: [0, 0], end: [1, 1], startCount: 2, endCount: 2, smooth: true } })] }) })
  const copy = JSON.parse(JSON.stringify(s)) as GpuScene
  resetSceneEffectScanCount()
  await driver.prepareScene(s, true)
  const memoized = derivedDriverFlags(raw)
  expect(sceneEffectScanCount()).toBe(1)
  await driver.prepareScene(copy, true)
  expect(derivedDriverFlags(raw)).toStrictEqual(memoized)
  expect(sceneEffectScanCount()).toBe(2)
})

test('memo hits still answer live device gates: hdr and managed flips match a fresh baseline', async () => {
  const { driver, raw } = fixture()
  const s = scene({ a: node({ gaussianRegion: { source: { x: 0, y: 0, w: 1, h: 1 }, output: { x: 0, y: 0, w: 2, h: 2 }, radii: [8, 8, 8] } }),
    b: node({ effects: [effect({ kind: 'background-blur', radius: 8, gradientBlur: { start: [0, 0], end: [1, 1], startCount: 2, endCount: 2, smooth: true } })] }) })
  resetSceneEffectScanCount()
  // One memo must serve every driver configuration. Under each gate
  // combination, re-prepare the SAME scene (memo hit) and a fresh equal-content
  // copy (rescan); both derivations must agree. The managed=false + hdr=false
  // corner also flips the unsketched background blur into a variable filter,
  // so the combinations really do split the derived answers.
  const configurations = [
    { hdr: false, managed: true },
    { hdr: true, managed: true },
    { hdr: true, managed: false },
    { hdr: false, managed: false },
  ]
  const derived: ReturnType<typeof derivedDriverFlags>[] = []
  for (const config of configurations) {
    driver.hdr = config.hdr
    raw.managed = config.managed
    const scansBefore = sceneEffectScanCount()
    await driver.prepareScene(s, true)
    // Every configuration after the first must hit the memo; the first visit
    // of the scene is the only one allowed to scan.
    expect(sceneEffectScanCount()).toBe(derived.length === 0 ? scansBefore + 1 : scansBefore)
    const memoized = derivedDriverFlags(raw)
    derived.push(memoized)
    const copy = JSON.parse(JSON.stringify(s)) as GpuScene
    await driver.prepareScene(copy, true)
    expect(derivedDriverFlags(raw), JSON.stringify(config)).toStrictEqual(memoized)
  }
  expect(sceneEffectScanCount()).toBe(1 + configurations.length)
  expect(derived[0].fullDensityRegionalGaussian).toBe(true)
  expect(derived[0].variableFilterRequested).toBe(false)
  expect(derived[1].fullDensityRegionalGaussian).toBe(false)
  expect(derived[2].variableFilterRequested).toBe(false)
  expect(derived[3].variableFilterRequested).toBe(true)
  // Unmanaged drivers never request canvas blur, so the regional gaussian
  // gate stays closed there even with hdr off; managed + hdr off opens it.
  expect(derived[3].fullDensityRegionalGaussian).toBe(false)
  expect(derived[0].fullDensityRegionalGaussian).toBe(true)
})
