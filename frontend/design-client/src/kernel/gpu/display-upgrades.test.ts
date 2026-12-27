import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { PipelineRegistry } from './pipeline-registry'
import { WebGpuDriver } from './webgpu'
import { baseCompositorModes, compositorModes, compositorPipelineMode } from './compositor-modes'
import type { GpuScene } from './types'

// CPU-only admission and command contracts for the two programs a displayed
// frame may run ahead of. Production initialize, prepareScene, registry and
// present dispatch are the real ones; only the GPU boundary below is fake
// (no WGSL, pixels or timing).

type Descriptor = {
  layout: any
  vertex: { module: any; entryPoint: string }
  fragment: { module: any; entryPoint: string; targets: any[]; constants?: Record<string, number> }
  primitive: { topology: string }
}
type Pipeline = Descriptor & { boundaryId: number }
const SHADOW = 'exactShadowOver', ANALYTIC = 'analyticSolidFragment'
const entryOf = (descriptor: Descriptor) => descriptor.fragment.entryPoint.replace(/_mode0$/, '')
function deferred<T = void>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function scene(overrides: Record<string, unknown> = {}): GpuScene {
  return {
    version: 8, width: 8, height: 8, output: { x: 0, y: 0, w: 8, h: 8 },
    extent: { x: 0, y: 0, w: 8, h: 8 }, floatCompositing: true,
    coherentSamples: false, integratedBlur: true, background: '#ffffff',
    transparent: false, grid: false, view: { x: 0, y: 0, zoom: 1 },
    roots: [], nodes: {}, vertices: [], ...overrides,
  } as GpuScene
}
function nonemptyScene(effects: unknown[] = []): GpuScene {
  const rect = { x: 0, y: 0, w: 8, h: 8 }
  return scene({ roots: ['node'], nodes: { node: {
    id: 'node', rect, matrix: [1, 0, 0, 1, 0, 0], inverse: [1, 0, 0, 1, 0, 0],
    size: [8, 8], fill: { first: 0, count: 0, rect, rule: 'nonzero' },
    fills: [], strokes: [], children: [], effects, opacity: 1, blend: 'normal',
  } } })
}
const nextTurn = () => new Promise<void>(resolve => setTimeout(resolve, 0))

function boundary(onPipeline?: (descriptor: Descriptor) => void | Promise<void>) {
  let nextId = 0
  const starts: Descriptor[] = []
  const device: any = {
    features: new Set(), limits: { maxTextureDimension2D: 16384, minUniformBufferOffsetAlignment: 256 },
    lost: new Promise(() => {}), addEventListener() {},
    createShaderModule: (descriptor: object) => ({ ...descriptor, getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: (descriptor: object) => descriptor,
    createPipelineLayout: (descriptor: object) => descriptor,
    async createRenderPipelineAsync(descriptor: Descriptor) {
      starts.push(descriptor)
      await onPipeline?.(descriptor)
      return { ...descriptor, boundaryId: ++nextId }
    },
    createBuffer: ({ size }: { size: number }) => ({ size, destroy() {} }),
    createTexture: ({ size, format }: { size: number[]; format: string }) => ({ width: size[0], height: size[1], format, destroy() {}, createView() { return {} } }),
    createBindGroup: (descriptor: any) => descriptor,
    createCommandEncoder: () => ({ beginRenderPass: () => ({
      setPipeline() {}, setBindGroup() {}, setScissorRect() {}, setVertexBuffer() {}, setStencilReference() {}, draw() {}, end() {},
    }), finish: () => ({}) }),
    pushErrorScope() {}, popErrorScope: async () => null,
    queue: { writeBuffer: vi.fn(), submit: vi.fn(), onSubmittedWorkDone: async () => {} },
  }
  const context = { configure() {}, getConfiguration: () => ({ toneMapping: { mode: 'standard' } }) }
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 })
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 1, RENDER_ATTACHMENT: 2, COPY_SRC: 4, COPY_DST: 8 })
  vi.stubGlobal('GPUBufferUsage', { UNIFORM: 1, STORAGE: 2, COPY_SRC: 4, COPY_DST: 8, VERTEX: 16 })
  vi.stubGlobal('OffscreenCanvas', class { constructor(readonly width: number, readonly height: number) {} getContext() { return context } })
  vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({ features: new Set(), requestDevice: async () => device }), getPreferredCanvasFormat: () => 'rgba8unorm' } })
  return { device, starts }
}
async function startDriver(onPipeline?: (descriptor: Descriptor) => void | Promise<void>, composeFlag?: string, lazyPipelines?: string, managed = true, coldStartPrograms = true) {
  vi.stubEnv('VITE_DESIGN_EMPTY_SCENE_COMPOSE', composeFlag)
  vi.stubEnv('VITE_DESIGN_LAZY_PIPELINES', lazyPipelines)
  const fake = boundary(onPipeline)
  const driver = new WebGpuDriver(managed, false, managed, false, false, coldStartPrograms)
  const raw = driver as unknown as { initialize(): Promise<void>; pipelines: PipelineRegistry; shadowOverPipeline?: Pipeline; analyticSolidPipeline?: Pipeline }
  await raw.initialize()
  return { driver, raw, ...fake }
}
function observe(promise: Promise<unknown>) {
  let done = false
  const result = promise.then(value => { done = true; return { ok: true as const, value } }, error => { done = true; return { ok: false as const, error } })
  return { result, done: () => done }
}

beforeEach(() => {
  vi.stubEnv('VITE_DESIGN_DYNAMIC_UNIFORMS', '0')
  vi.stubEnv('VITE_DESIGN_GPU_TIMINGS', '0')
  vi.stubEnv('VITE_DESIGN_SAMPLE_ONLY_COVERAGE', '0')
  vi.stubEnv('VITE_DESIGN_STATIC_IMAGE_BLUR_CACHE', '0')
  vi.stubEnv('VITE_DESIGN_PIPELINE_IDLE_WARMUP', '0')
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('programs a displayed frame may run ahead of', () => {
  test('a displayed frame neither waits for nor starts them; an export or readback starts and waits for both', async () => {
    const shadow = deferred(), analytic = deferred()
    const { driver, raw, starts } = await startDriver(descriptor =>
      entryOf(descriptor) === SHADOW ? shadow.promise : entryOf(descriptor) === ANALYTIC ? analytic.promise : undefined)
    const names = () => starts.map(entryOf)
    // The frame returns while neither program has even been requested.
    await driver.prepareScene(nonemptyScene(), true)
    expect(names()).not.toContain(SHADOW); expect(names()).not.toContain(ANALYTIC)
    expect(raw.shadowOverPipeline).toBeUndefined(); expect(raw.analyticSolidPipeline).toBeUndefined()
    driver.begin(new Float32Array(0))
    expect(driver.exactShadowOver).toBe(false); expect(driver.analyticSolidsReady).toBe(false)
    const exported = observe(driver.prepareScene(nonemptyScene(), false))
    await nextTurn()
    expect(exported.done()).toBe(false)
    expect(names().filter(name => name === SHADOW)).toHaveLength(1)
    expect(names().filter(name => name === ANALYTIC)).toHaveLength(1)
    analytic.resolve()
    await nextTurn()
    expect(exported.done(), 'an export waits for both programs').toBe(false)
    shadow.resolve()
    expect(await exported.result).toEqual({ ok: true, value: undefined })
    expect(raw.shadowOverPipeline).toBeDefined(); expect(raw.analyticSolidPipeline).toBeDefined()
    // The frame that began earlier keeps its decision; the next one adopts both.
    expect(driver.exactShadowOver).toBe(false); expect(driver.analyticSolidsReady).toBe(false)
    driver.begin(new Float32Array(0))
    expect(driver.exactShadowOver).toBe(true); expect(driver.analyticSolidsReady).toBe(true)
  })
  test('the first Windows presentation serializes upgrades and shares them with later exact requests', async () => {
    const shadow = deferred(), analytic = deferred()
    const { driver, starts } = await startDriver(descriptor =>
      entryOf(descriptor) === SHADOW ? shadow.promise : entryOf(descriptor) === ANALYTIC ? analytic.promise : undefined)
    const names = () => starts.map(entryOf)
    const count = () => names().filter(name => name === SHADOW || name === ANALYTIC).length
    await driver.prepareScene(nonemptyScene(), true)
    await nextTurn()
    expect(count()).toBe(0)
    driver.presentFrame({} as never)
    await nextTurn()
    expect(count()).toBe(1)
    expect(names()).toContain(SHADOW)
    // A frame encoding while they build runs without them.
    driver.begin(new Float32Array(0))
    expect(driver.exactShadowOver).toBe(false); expect(driver.analyticSolidsReady).toBe(false)
    const exact = observe(driver.prepareScene(nonemptyScene(), false))
    shadow.resolve()
    await nextTurn()
    expect(count()).toBe(2)
    expect(exact.done()).toBe(false)
    analytic.resolve()
    expect(await exact.result).toMatchObject({ ok: true })
    expect(driver.exactShadowOver).toBe(false); expect(driver.analyticSolidsReady).toBe(false)
    driver.begin(new Float32Array(0))
    expect(driver.exactShadowOver).toBe(true); expect(driver.analyticSolidsReady).toBe(true)
    // Every later presented frame reuses the same build.
    driver.presentFrame({} as never); driver.presentFrame({} as never)
    await nextTurn()
    expect(count()).toBe(2)
  })
  test('a presented blank scene asks for nothing; the first presented scene that draws does', async () => {
    const { driver, starts } = await startDriver()
    const count = () => starts.map(entryOf).filter(name => name === SHADOW || name === ANALYTIC).length
    await driver.prepareScene(scene(), true)
    driver.presentFrame({} as never)
    await nextTurn()
    expect(count()).toBe(0)
    await driver.prepareScene(nonemptyScene(), true)
    driver.presentFrame({} as never)
    await nextTurn()
    expect(count()).toBe(2)
  })
  test('an unmanaged device never requests them, and its solid group keeps the analytic program', async () => {
    const { driver, raw, starts } = await startDriver(undefined, undefined, undefined, false)
    await driver.prepareScene(nonemptyScene(), true)
    expect(raw.analyticSolidPipeline).toBeDefined()
    driver.presentFrame({} as never)
    await driver.prepareScene(nonemptyScene(), false)
    await nextTurn()
    expect(starts.map(entryOf)).not.toContain(SHADOW)
    expect(starts.map(entryOf).filter(name => name === ANALYTIC)).toHaveLength(1)
  })
  test.each(['1', '0'])('a failed program rejects later frames without retry (specialization %s)', async flag => {
    vi.stubEnv('VITE_DESIGN_SHADER_SPECIALIZATION', flag)
    const failure = new Error('device rejected the shadow program')
    const { driver, starts } = await startDriver(descriptor => { if (entryOf(descriptor) === SHADOW) throw failure })
    // The first frame is not affected: nothing had been requested yet.
    await driver.prepareScene(nonemptyScene(), true)
    driver.presentFrame({} as never)
    await nextTurn(); await nextTurn()
    await expect(driver.prepareScene(nonemptyScene(), true)).rejects.toBe(failure)
    await expect(driver.prepareScene(nonemptyScene(), false)).rejects.toBe(failure)
    // A failed serial upgrade must not launch the next stage. The generic path started both in parallel.
    expect(starts.map(entryOf).filter(name => name === SHADOW)).toHaveLength(1)
    expect(starts.map(entryOf).filter(name => name === ANALYTIC)).toHaveLength(flag === '1' ? 0 : 1)
  })
  test('an export before any presented frame fails with the build error of either program', async () => {
    const failure = new Error('device rejected the analytic program')
    const { driver } = await startDriver(descriptor => { if (entryOf(descriptor) === ANALYTIC) throw failure })
    await expect(driver.prepareScene(nonemptyScene(), false)).rejects.toBe(failure)
    await expect(driver.prepareScene(nonemptyScene(), true)).rejects.toBe(failure)
  })
  test.each([undefined, '1'])('the opt-in compose path still builds the shadow program in its own group (flag %s)', async composeFlag => {
    const { driver, starts } = await startDriver(undefined, composeFlag)
    const names = () => starts.map(entryOf)
    await driver.prepareScene(nonemptyScene(), true)
    driver.begin(new Float32Array(0))
    expect(driver.exactShadowOver).toBe(composeFlag === '1')
    expect(names()).not.toContain(ANALYTIC)
    driver.presentFrame({} as never)
    await nextTurn()
    expect(names()).toContain(ANALYTIC)
    expect(names().filter(name => name === SHADOW)).toHaveLength(1)
    driver.begin(new Float32Array(0))
    expect(driver.exactShadowOver).toBe(true); expect(driver.analyticSolidsReady).toBe(true)
  })
  test('eager pipelines build both with the device', async () => {
    const { driver, raw, starts } = await startDriver(undefined, undefined, '0')
    expect(raw.shadowOverPipeline).toBeDefined(); expect(raw.analyticSolidPipeline).toBeDefined()
    driver.presentFrame({} as never)
    await nextTurn()
    expect(starts.map(entryOf).filter(name => name === SHADOW || name === ANALYTIC)).toHaveLength(2)
    driver.begin(new Float32Array(0))
    expect(driver.exactShadowOver).toBe(true); expect(driver.analyticSolidsReady).toBe(true)
  })
  test('macOS/default hosts without coldStartPrograms keep uncloned generic shaders and build both programs before frame 1', async () => {
    const { driver, raw, starts } = await startDriver(undefined, undefined, undefined, true, false)
    // Paint and present use the generic entries without specialized suffixes.
    expect(starts.every(d => !/_mode0$/.test(d.fragment.entryPoint))).toBe(true)
    await driver.prepareScene(nonemptyScene(), true)
    expect(raw.shadowOverPipeline).toBeDefined()
    expect(raw.analyticSolidPipeline).toBeDefined()
    driver.begin(new Float32Array(0))
    expect(driver.exactShadowOver).toBe(true)
    expect(driver.analyticSolidsReady).toBe(true)
  })
})

describe('Windows cold-start coverage program demand', () => {
  const hasTarget = (descriptor: Descriptor, format: string) =>
    descriptor.fragment.targets.some(target => target.format === format)
  const modeOf = (descriptor: Descriptor) =>
    descriptor.fragment.constants?.COMPOSITOR_MODE ??
    Number(descriptor.fragment.entryPoint.match(/COMPOSITOR_MODE(\d+)/)?.[1])
  const binaryPrograms = (starts: Descriptor[]) => starts.filter(descriptor =>
    hasTarget(descriptor, 'rgba8unorm') && /^(?:fragment|maskExtrema)/.test(descriptor.fragment.entryPoint))
  const scalarPrograms = (starts: Descriptor[]) => starts.filter(descriptor =>
    hasTarget(descriptor, 'r32float') && entryOf(descriptor) !== 'exactAlphaResolve')

  const conditional = [25, 26, 27, 28, 30]
  const conditionalStarts = (starts: Descriptor[]) => starts.map(modeOf)
    .filter(mode => conditional.includes(mode)).sort((a, b) => a - b)

  test('a plain Windows readback requires binary coverage, then a shadow restores the full barrier', async () => {
    const { driver, starts } = await startDriver()
    await driver.prepareScene(nonemptyScene(), false, undefined, true)
    expect(driver.binaryCoveragePipelineReady).toBe(true)
    expect(starts.map(entryOf)).not.toContain(ANALYTIC)
    expect(starts.map(entryOf)).not.toContain(SHADOW)
    expect(conditionalStarts(starts)).toEqual([])
    await driver.prepareScene(nonemptyScene([{ kind: 'shadow' }]), false, undefined, true)
    expect(starts.map(entryOf)).toEqual(expect.arrayContaining([SHADOW, ANALYTIC]))
    expect(conditionalStarts(starts)).toContain(25)
  })

  test('disabled shader specialization retains the original readback barrier', async () => {
    vi.stubEnv('VITE_DESIGN_SHADER_SPECIALIZATION', '0')
    const { driver, starts } = await startDriver()
    await driver.prepareScene(nonemptyScene(), false, undefined, true)
    expect(starts.map(entryOf)).toEqual(expect.arrayContaining([SHADOW, ANALYTIC]))
  })

  test('integer solid readback skips unused builds, then a fractional gradient requires the general pipelines', async () => {
    const { driver, starts } = await startDriver()
    const frame = nonemptyScene()
    const words = new Float32Array(28)
    words.set([1, 0, 8, 8, 1, 7, 0, 0, 1, 7])
    frame.curves = words
    const node = frame.nodes.node!
    node.fill = { ...node.fill, count: 3, area: { first: 0, count: 7 } }
    node.fills = [{ kind: 'solid', blend: 'normal' } as typeof node.fills[number]]
    await driver.prepareScene(frame, false, undefined, true)
    expect(starts.map(modeOf)).toContain(102)
    const readback = starts.find(d => modeOf(d) === 102)?.fragment.module
    expect(readback?.code).not.toMatch(/fn (linearGradient|linearImage|sketchGradientPaint)\(/)
    expect(starts.filter(d => modeOf(d) !== 102).every(d => d.fragment.module !== readback)).toBe(true)
    expect(starts.map(modeOf)).not.toContain(100)
    expect(starts.map(modeOf)).not.toContain(101)
    expect(starts.map(entryOf)).not.toContain('areaFragment')
    expect(starts.some(d => modeOf(d) === 12 && hasTarget(d, 'r32float'))).toBe(true)
    words[15] = 0x3fd0
    words[12] = 1 // one binary64 bit beyond the exact quarter
    expect(() => driver.begin(new Float32Array(), words)).toThrow('Rectangle coverage inputs changed')
    node.fills[0]!.kind = 'linear'
    await driver.prepareScene(frame, false, undefined, true)
    expect(starts.map(modeOf)).toEqual(expect.arrayContaining([100, 101]))
    expect(starts.map(entryOf).filter(e => e === 'areaFragment')).toHaveLength(3)
  })

  test('only a prepared normal backdrop can service a normal draw', () => {
    const u = new Float32Array(256)
    const ready = new Map<number, boolean>()
    u[16] = 25
    expect(compositorPipelineMode(u, ready)).toBe(25)
    ready.set(99, true)
    expect(compositorPipelineMode(u, ready)).toBe(99)
    for (const blend of [1, 12, 18, 19, NaN]) {
      u[17] = blend
      expect(compositorPipelineMode(u, ready)).toBe(25)
    }
    u[17] = 0
    ready.set(25, true)
    expect(compositorPipelineMode(u, ready)).toBe(25)
    const scene = nonemptyScene([{ kind: 'background-blur', visible: true, radius: 3 }])
    const reference = compositorModes({ ...scene, softwareRaster: true }, true, true)
    expect(reference.has(25)).toBe(true)
    expect(reference.has(99)).toBe(false)
  })

  test('normal-only Windows replacement is isolated from dynamic blends, exact output and the disabled host', async () => {
    const lens = nonemptyScene([{ kind: 'background-blur', visible: true, radius: 3 }])
    const { driver, starts } = await startDriver()
    const modes = () => starts.map(modeOf).filter(m => m === 25 || m === 99)
    await driver.prepareScene(lens, true)
    expect(modes()).toEqual([99])
    await driver.prepareScene(lens, false)
    expect(modes()).toEqual([99, 25])
    const dynamic = nonemptyScene([{ kind: 'glass', visible: true }])
    dynamic.nodes.node!.blend = 'multiply'
    dynamic.nodes.second = { ...lens.nodes.node!, id: 'second' }
    const other = await startDriver()
    await other.driver.prepareScene(dynamic, true)
    expect(other.starts.map(modeOf).filter(m => m === 25 || m === 99)).toEqual([25])
    await other.driver.prepareScene(lens, true)
    expect(other.starts.map(modeOf).filter(m => m === 25 || m === 99)).toEqual([25])
    vi.stubEnv('VITE_DESIGN_SHADER_SPECIALIZATION', '0')
    const off = await startDriver()
    await off.driver.prepareScene(lens, true)
    expect(off.starts.map(modeOf).filter(m => m === 25 || m === 99)).toEqual([25])
  })

  test('a managed Windows first display starts both paint variants before coverage settles and reuses them', async () => {
    const coverage = deferred()
    const { driver, starts } = await startDriver(d =>
      entryOf(d) === 'solidFragment' ? coverage.promise : undefined)
    const painting = () => starts.map(modeOf).filter(mode => [2, 100, 101].includes(mode))
    const first = driver.prepareScene(nonemptyScene(), true)
    try {
      await vi.waitFor(() => expect(painting()).toEqual([100, 101]))
    } finally { coverage.resolve() }
    await first
    await driver.prepareScene(nonemptyScene(), true)
    expect(painting()).toEqual([100, 101])
  })

  test('Windows display uses compact stages and keeps other modes on the complete compositor', async () => {
    const { driver, starts } = await startDriver()
    await driver.prepareScene(nonemptyScene(), true)
    const paint = starts.find(d => modeOf(d) === 100)!
    const image = starts.find(d => modeOf(d) === 101)!
    expect(paint.vertex.module.code).toContain('fn quad(')
    expect(paint.vertex.module.code).not.toContain('fn linearImage(')
    expect(paint.fragment.module.code).toContain('fn ' + paint.fragment.entryPoint + '(')
    expect(image.fragment.module.code).toContain('fn ' + image.fragment.entryPoint + '(')
    await driver.prepareScene(nonemptyScene(), false)
    const dynamic = starts.find(d => modeOf(d) === 25)!
    expect(dynamic.fragment.module.code).toContain('fn ' + dynamic.fragment.entryPoint + '(')
    expect(dynamic.fragment.module.code.length).toBeGreaterThan(paint.fragment.module.code.length)
  })

  test('Windows first display waits only for used programs and later exact work fills the same registry', async () => {
    const { driver, starts } = await startDriver()
    await driver.prepareSourceDisplay()
    await driver.prepareScene(nonemptyScene(), true)
    expect(conditionalStarts(starts)).toEqual([])
    const lens = nonemptyScene([{ kind: 'background-blur', visible: true, radius: 2 }])
    lens.nodes.node!.blend = 'multiply'
    await driver.prepareScene(lens, true)
    expect(conditionalStarts(starts)).toEqual([25, 26, 27])
    await driver.prepareScene(lens, true)
    await driver.prepareScene(nonemptyScene(), false)
    expect(conditionalStarts(starts)).toEqual(conditional)
  })

  test('Windows starts demanded backdrop programs alongside coverage and waits for both', async () => {
    const coverage = deferred(), backdrop = deferred()
    const { driver, starts } = await startDriver(d =>
      entryOf(d) === 'solidFragment' ? coverage.promise : modeOf(d) === 25 ? backdrop.promise : undefined)
    const lens = nonemptyScene([
      { kind: 'background-blur', visible: true, radius: 2 },
      { kind: 'shadow', visible: true, radius: 3 },
    ])
    lens.nodes.node!.blend = 'screen'
    const pending = observe(driver.prepareScene(lens, true))
    await nextTurn()
    expect(starts.map(entryOf)).toContain('solidFragment')
    expect(conditionalStarts(starts)).toEqual([25, 26, 27])
    coverage.resolve()
    await nextTurn()
    // The long-running backdrop must never serialize the shadow program.
    expect(starts.map(modeOf)).toContain(6)
    expect(pending.done()).toBe(false)
    backdrop.resolve()
    expect(await pending.result).toEqual({ ok: true, value: undefined })
    expect(conditionalStarts(starts)).toEqual([25, 26, 27])
  })

  test('an early Windows mode failure cannot mask the primary coverage failure', async () => {
    const coverage = deferred()
    const { driver } = await startDriver(d => {
      if (entryOf(d) === 'solidFragment') return coverage.promise
      if (modeOf(d) === 99) throw Error('backdrop failed first')
    })
    const pending = observe(driver.prepareScene(nonemptyScene([{ kind: 'background-blur', visible: true }]), true))
    await nextTurn()
    expect(pending.done()).toBe(false)
    const error = Error('coverage failed')
    coverage.reject(error)
    expect(await pending.result).toEqual({ ok: false, error })
  })

  test('Windows display admits rotated backdrops, glass, passthrough and luminance independently', () => {
    const plain = nonemptyScene()
    const selected = (s: GpuScene) => conditional.filter(mode => compositorModes(s, true).has(mode))
    expect(compositorModes(plain, true)).toEqual(new Set(baseCompositorModes.filter(m => !conditional.includes(m))))
    expect(compositorModes(plain)).toEqual(new Set(baseCompositorModes))
    expect(selected(nonemptyScene([{ kind: 'glass', visible: true }]))).toEqual([25, 26, 27])
    expect(selected(nonemptyScene([{ kind: 'background-blur', visible: false }]))).toEqual([])
    expect(selected(nonemptyScene([{ kind: 'blur', visible: true, radius: 8 }]))).toEqual([])
    plain.nodes.node!.passthrough = true
    expect(selected(plain)).toEqual([28])
    plain.nodes.node!.maskType = 'luminance'
    expect(selected(plain)).toEqual([28, 30])
    plain.nodes.node!.rotatedBackdropBounds = [0, 0, 8, 8]
    expect(selected(plain)).toEqual(conditional)
  })

  test('without Windows host policy, display still prepares the entire base set', async () => {
    const { driver, starts } = await startDriver(undefined, undefined, undefined, true, false)
    await driver.prepareScene(nonemptyScene(), true)
    expect(conditionalStarts(starts)).toEqual(conditional)
  })

  test.each([25, 99])('Windows backdrop pipeline %i reports failure without recompiling on that device', async mode => {
    const { driver, starts } = await startDriver(d => { if (modeOf(d) === mode) throw Error('backdrop build failed') })
    await driver.prepareScene(nonemptyScene(), true)
    const lens = nonemptyScene([{ kind: 'background-blur', visible: true, radius: 2 }])
    if (mode === 25) lens.nodes.node!.blend = 'multiply'
    await expect(driver.prepareScene(lens, true)).rejects.toThrow('backdrop build failed')
    await expect(driver.prepareScene(lens, true)).rejects.toThrow('backdrop build failed')
    expect(starts.filter(d => modeOf(d) === mode)).toHaveLength(1)
  })

  test('a plain scene prepares neither coverage group; only the binary paint program follows the first presented frame', async () => {
    const { driver, starts } = await startDriver()
    await driver.prepareScene(nonemptyScene(), true)
    expect(binaryPrograms(starts)).toEqual([])
    expect(scalarPrograms(starts)).toEqual([])
    driver.presentFrame({} as never)
    await nextTurn()
    expect(binaryPrograms(starts).map(modeOf)).toEqual([12])
    expect(scalarPrograms(starts)).toEqual([])
  })

  test('spread inner shadow demand prepares only scalar mask extrema, never the r32float coverage modes', async () => {
    const { driver, starts } = await startDriver()
    await driver.prepareScene(nonemptyScene([
      { id: 'e', kind: 'inner-shadow', visible: true, radius: 8, spread: 4, x: 0, y: 0, color: '#000000', opacity: 1 },
    ]), true)
    const scalar = scalarPrograms(starts)
    expect(scalar.map(entryOf)).toEqual(['maskExtrema'])
    expect(binaryPrograms(starts)).toEqual([])
  })

  test('analytic path demand keeps both binary coverage modes before the frame', async () => {
    const s = nonemptyScene()
    s.nodes.node!.fill = { ...s.nodes.node!.fill, analytic: { first: 0, count: 1 } }
    const { driver, starts } = await startDriver()
    await driver.prepareScene(s, true)
    expect(binaryPrograms(starts).map(modeOf).sort((a, b) => a - b)).toEqual([12, 20])
    driver.presentFrame({} as never)
    await nextTurn()
    expect(binaryPrograms(starts)).toHaveLength(2)
  })

  test('source display warmup leaves path, layer, filter and optional mode groups to prepareScene', async () => {
    const { driver, starts } = await startDriver()
    await driver.prepareSourceDisplay()
    const names = starts.map(entryOf)
    expect(starts.map(d => d.vertex.entryPoint)).not.toContain('solidQuad')
    expect(starts.map(d => d.vertex.entryPoint)).not.toContain('areaQuad')
    expect(names).not.toContain('maskExtrema')
    expect(starts.some(d => ['dense-paint', 'source-layer', 'source-image-layer'].includes(d.vertex.module.label))).toBe(false)
    expect(binaryPrograms(starts)).toEqual([])
    expect(scalarPrograms(starts)).toEqual([])
    expect(starts.map(modeOf).filter(mode => [5, 6, 60, 74, 75].includes(mode))).toEqual([])
  })
})
