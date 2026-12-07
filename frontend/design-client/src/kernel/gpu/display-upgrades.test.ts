import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { PipelineRegistry } from './pipeline-registry'
import { WebGpuDriver } from './webgpu'
import type { GpuScene } from './types'

// CPU-only admission and command contracts for the two programs a displayed
// frame may run ahead of. Production initialize, prepareScene, registry and
// present dispatch are the real ones; only the GPU boundary below is fake
// (no WGSL, pixels or timing).
// Run with an isolated Vitest config whose setupFiles is empty.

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
function nonemptyScene(): GpuScene {
  const rect = { x: 0, y: 0, w: 8, h: 8 }
  return scene({ roots: ['node'], nodes: { node: {
    id: 'node', rect, matrix: [1, 0, 0, 1, 0, 0], inverse: [1, 0, 0, 1, 0, 0],
    size: [8, 8], fill: { first: 0, count: 0, rect, rule: 'nonzero' },
    fills: [], strokes: [], children: [], effects: [], opacity: 1, blend: 'normal',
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
  test('the first presented frame asks for both, once; nothing asks before it', async () => {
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
    expect(count()).toBe(2)
    // A frame encoding while they build runs without them.
    driver.begin(new Float32Array(0))
    expect(driver.exactShadowOver).toBe(false); expect(driver.analyticSolidsReady).toBe(false)
    shadow.resolve(); analytic.resolve()
    await nextTurn()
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
  test('a failed program fails every later frame of the device with its error and is not requested again', async () => {
    const failure = new Error('device rejected the shadow program')
    const { driver, starts } = await startDriver(descriptor => { if (entryOf(descriptor) === SHADOW) throw failure })
    // The first frame is not affected: nothing had been requested yet.
    await driver.prepareScene(nonemptyScene(), true)
    driver.presentFrame({} as never)
    await nextTurn(); await nextTurn()
    await expect(driver.prepareScene(nonemptyScene(), true)).rejects.toBe(failure)
    await expect(driver.prepareScene(nonemptyScene(), false)).rejects.toBe(failure)
    expect(starts.map(entryOf).filter(name => name === SHADOW || name === ANALYTIC)).toHaveLength(2)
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
