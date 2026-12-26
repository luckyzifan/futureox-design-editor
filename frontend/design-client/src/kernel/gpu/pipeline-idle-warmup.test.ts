import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { PipelineRegistry } from './pipeline-registry'
import { WebGpuDriver } from './webgpu'
import { baseCompositorModes } from './compositor-modes'

// Strict opt-in contract for the idle pipeline warmup. Without the exact
// string '1' not a single device call may happen after a presented frame;
// with '1' the fixed base compositor modes plus the two canvas spatial blur
// programs are admitted through the ordinary preparation paths. Only the GPU
// boundary is fake; scheduling, gating, budget and cancellation run for real.

function warmFixture(options: { modePipelines?: number[] } = {}) {
  vi.stubGlobal('OffscreenCanvas', class {})
  const descriptors: any[] = []
  let nextId = 0
  const device = {
    features: new Set(),
    limits: { maxTextureDimension2D: 16384, maxColorAttachments: 4, maxColorAttachmentBytesPerSample: 64 },
    createShaderModule: (d: any) => d,
    createPipelineLayout: (d: any) => d,
    createRenderPipelineAsync: vi.fn(async (d: any) => { descriptors.push(d); return { ...d, id: ++nextId } }),
    pushErrorScope: vi.fn(), popErrorScope: vi.fn(async () => null),
    destroy() {},
  }
  const driver = new WebGpuDriver(true)
  const raw = driver as any
  Object.assign(raw, {
    device, layout: {}, pipelines: new PipelineRegistry(), initialized: true,
    modePipelines: new Map([...(options.modePipelines ?? [12]).map(mode => [mode, { mode }] as const)]),
    compositorModule: { label: 'fixture compositor' }, displayImageBaseSource: 'fixture source; WGSL checked elsewhere',
    closeOver() {},
  })
  return { driver, raw, device, descriptors }
}

beforeEach(() => { vi.stubEnv('VITE_DESIGN_PIPELINE_IDLE_WARMUP', '0') })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

async function presentAndIdle(fixture: ReturnType<typeof warmFixture>, ms = 60) {
  fixture.driver.presentFrame({} as never)
  await vi.advanceTimersByTimeAsync(ms)
  await vi.advanceTimersByTimeAsync(0)
}

test('explicit "0" kill switch keeps the idle warmup fully off', async () => {
  vi.stubEnv('VITE_DESIGN_PIPELINE_IDLE_WARMUP', '0')
  vi.useFakeTimers()
  const f = warmFixture()
  await presentAndIdle(f)
  await presentAndIdle(f)
  expect(f.device.createRenderPipelineAsync).not.toHaveBeenCalled()
  expect(f.raw.pipelineWarmups).toBe(0)
})

test('default (unset) warms the fixed base compositor modes and the two blur programs once', async () => {
  vi.unstubAllEnvs()
  vi.useFakeTimers()
  const f = warmFixture()
  await presentAndIdle(f)
  expect(f.raw.pipelineWarmups).toBe(1)
})

test('Windows idle preparation does not reintroduce deferred scene programs', async () => {
  vi.unstubAllEnvs()
  vi.useFakeTimers()
  const f = warmFixture()
  f.raw.coldStartPrograms = true
  await presentAndIdle(f)
  const modes = f.descriptors.map(d => d.fragment.constants?.COMPOSITOR_MODE).filter(Number.isInteger)
  expect(modes.sort((a: number, b: number) => a - b)).toEqual([1, 2, 15, 19, 21, 23, 24, 29])
})

test("opt-in '1' warms the fixed base compositor modes and the two blur programs once", async () => {
  vi.stubEnv('VITE_DESIGN_PIPELINE_IDLE_WARMUP', '1')
  vi.useFakeTimers()
  const f = warmFixture()
  await presentAndIdle(f)
  expect(f.raw.pipelineWarmups).toBe(1)
  const constants = f.descriptors
    .filter(d => d.fragment.constants && 'COMPOSITOR_MODE' in d.fragment.constants)
    .map(d => d.fragment.constants.COMPOSITOR_MODE)
  // Mode 12 was already published by the paint program, the rest is warmed.
  expect(constants.sort((a: number, b: number) => a - b))
    .toEqual(baseCompositorModes.filter(mode => mode !== 12).sort((a, b) => a - b))
  const entries = f.descriptors.map(d => d.fragment.entryPoint)
  expect(entries).toContain('canvasMotionBlur')
  expect(entries).toContain('canvasZoomBlur')
  // Warmed descriptors match what a first real use would build.
  const blurred = f.descriptors.find(d => d.fragment.entryPoint === 'canvasMotionBlur')
  expect(blurred.vertex.entryPoint).toBe('quad')
  expect(blurred.primitive.topology).toBe('triangle-list')
  // One warmup per presented driver lifecycle; repeats are no-ops.
  const after = f.descriptors.length
  f.driver.presentFrame({} as never)
  await presentAndIdle(f)
  expect(f.descriptors.length).toBe(after)
  expect(f.raw.pipelineWarmups).toBe(1)
})

test('warmup defers while a frame scope is open and yields to the real frame', async () => {
  vi.stubEnv('VITE_DESIGN_PIPELINE_IDLE_WARMUP', '1')
  vi.useFakeTimers()
  const f = warmFixture()
  f.raw.frameScopeOpen = true
  f.driver.presentFrame({} as never)
  await vi.advanceTimersByTimeAsync(60)
  expect(f.descriptors.length).toBe(0)
  expect(f.raw.pipelineWarmupDefers).toBe(1)
  // Real frame ends; the next idle slot runs the warmup.
  f.raw.frameScopeOpen = false
  await vi.advanceTimersByTimeAsync(60)
  await vi.advanceTimersByTimeAsync(0)
  expect(f.raw.pipelineWarmups).toBe(1)
  expect(f.descriptors.length).toBeGreaterThan(0)
})

test('Windows paint builds leave speculative blur out of a busy display upgrade window', async () => {
  vi.useFakeTimers()
  vi.stubEnv('VITE_DESIGN_PIPELINE_IDLE_WARMUP', '1')
  const f = warmFixture({ modePipelines: [...baseCompositorModes, 100, 101] })
  f.raw.compositorEntries = { splitPaint: true, entry: () => undefined }
  let finish!: () => void
  f.raw.displayUpgrades = new Promise<void>(resolve => { finish = resolve })
  await presentAndIdle(f, 400)
  expect(f.driver.pipelineWarmups).toBe(1)
  expect(f.descriptors).toHaveLength(0)
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(f.descriptors).toHaveLength(0)
  expect(f.driver.pipelineWarmupFailures).toBe(0)
})

test('time budget cap skips the remaining warmup stages', async () => {
  vi.stubEnv('VITE_DESIGN_PIPELINE_IDLE_WARMUP', '1')
  vi.useFakeTimers()
  const previous = (WebGpuDriver as any).warmupTimeBudgetMs
  ;(WebGpuDriver as any).warmupTimeBudgetMs = 0
  try {
    const f = warmFixture()
    await presentAndIdle(f)
    expect(f.descriptors.some(d => d.fragment.constants?.COMPOSITOR_MODE !== undefined)).toBe(true)
    expect(f.descriptors.some(d => d.fragment.entryPoint === 'canvasMotionBlur')).toBe(false)
  } finally {
    ;(WebGpuDriver as any).warmupTimeBudgetMs = previous
  }
})

test('dispose cancels a pending warmup before it starts', async () => {
  vi.stubEnv('VITE_DESIGN_PIPELINE_IDLE_WARMUP', '1')
  vi.useFakeTimers()
  const f = warmFixture()
  f.driver.presentFrame({} as never)
  f.driver.dispose()
  await vi.advanceTimersByTimeAsync(120)
  expect(f.device.createRenderPipelineAsync).not.toHaveBeenCalled()
  expect(f.raw.pipelineWarmups).toBe(0)
})

test('device loss cancels a pending warmup before it starts', async () => {
  vi.stubEnv('VITE_DESIGN_PIPELINE_IDLE_WARMUP', '1')
  vi.useFakeTimers()
  const f = warmFixture()
  f.driver.presentFrame({} as never)
  // The device-lost callback cancels the armed idle task.
  f.raw.lost = true
  ;(f.raw as any).cancelPipelineWarmup()
  await vi.advanceTimersByTimeAsync(120)
  expect(f.device.createRenderPipelineAsync).not.toHaveBeenCalled()
  expect(f.raw.pipelineWarmups).toBe(0)
})

test('a lost device between warmup stages stops further speculative work', async () => {
  vi.stubEnv('VITE_DESIGN_PIPELINE_IDLE_WARMUP', '1')
  vi.useFakeTimers()
  const f = warmFixture()
  // Hold every stage's compilation on a timer so loss lands mid-warmup.
  f.device.createRenderPipelineAsync.mockImplementation(async (d: any) => {
    await new Promise((resolve) => setTimeout(resolve, 30))
    f.descriptors.push(d)
    return d
  })
  f.driver.presentFrame({} as never)
  await vi.advanceTimersByTimeAsync(55)
  expect(f.raw.pipelineWarmups).toBe(1)
  // Lose the device while the mode stage is still compiling.
  f.raw.lost = true
  await vi.advanceTimersByTimeAsync(200)
  await vi.advanceTimersByTimeAsync(0)
  expect(f.descriptors.some(d => d.fragment.entryPoint === 'canvasMotionBlur')).toBe(false)
})

test('warmup failure is absorbed into a counter and never escapes', async () => {
  vi.stubEnv('VITE_DESIGN_PIPELINE_IDLE_WARMUP', '1')
  vi.useFakeTimers()
  const f = warmFixture()
  f.device.createRenderPipelineAsync.mockRejectedValue(Error('warmup fixture failure'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await expect(presentAndIdle(f)).resolves.toBeUndefined()
  expect(f.raw.pipelineWarmupFailures).toBe(1)
  expect(f.raw.pipelineWarmups).toBe(1)
})

test('already prepared modes are not recompiled by the warmup', async () => {
  vi.stubEnv('VITE_DESIGN_PIPELINE_IDLE_WARMUP', '1')
  vi.useFakeTimers()
  const f = warmFixture({ modePipelines: [...baseCompositorModes] })
  await presentAndIdle(f)
  const constants = f.descriptors
    .filter(d => d.fragment.constants && 'COMPOSITOR_MODE' in d.fragment.constants)
    .map(d => d.fragment.constants.COMPOSITOR_MODE)
  expect(constants).toEqual([])
  expect(f.descriptors.map(d => d.fragment.entryPoint).sort())
    .toEqual(['canvasMotionBlur', 'canvasZoomBlur'])
})
