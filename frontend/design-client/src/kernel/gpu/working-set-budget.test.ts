import { afterEach, expect, test, vi } from 'vitest'
import { workingSetBudget, UNLIMITED_GPU_WORKING_BUDGET_BYTES, usesNativeNavigationWorkingBudget } from './working-set-budget'
import { GpuRenderer } from './renderer'
import type { Driver, GpuScene } from './types'
afterEach(() => vi.unstubAllEnvs())
test('default admission is uncapped for every target without artificial static GPU limits', () => {
  expect(workingSetBudget(512,512,false)).toBe(UNLIMITED_GPU_WORKING_BUDGET_BYTES)
  expect(workingSetBudget(2560,1440,true)).toBe(UNLIMITED_GPU_WORKING_BUDGET_BYTES)
  expect(workingSetBudget(5120,2880,true)).toBe(UNLIMITED_GPU_WORKING_BUDGET_BYTES)
  expect(workingSetBudget(8192,8192,true)).toBe(UNLIMITED_GPU_WORKING_BUDGET_BYTES)
  expect(workingSetBudget(Infinity,1,true)).toBe(UNLIMITED_GPU_WORKING_BUDGET_BYTES)
  expect(workingSetBudget(8192,8192,false)).toBe(UNLIMITED_GPU_WORKING_BUDGET_BYTES)
  expect(workingSetBudget(512,512,false,0,0)).toBe(UNLIMITED_GPU_WORKING_BUDGET_BYTES)
})
test('an explicit host budget supports unlimited (0) and > 4 GiB without uint32 wrap or artificial 4096 MiB cap', () => {
  const MiB = 1024 * 1024
  for (const configured of [256, 512, 1024, 1536, 2048, 4096, 8192, 16384]) {
    expect(workingSetBudget(512, 512, false, 0, configured)).toBe(configured * MiB)
    expect(workingSetBudget(8192, 8192, true, 8192 ** 2, configured)).toBe(configured * MiB)
  }
  expect(workingSetBudget(512, 512, false, 0, 4096)).toBe(4_294_967_296)
  expect(workingSetBudget(512, 512, false, 0, 16384)).toBe(17_179_869_184)
  for (const invalid of [255, -1, 512.5, NaN, Infinity, '4096', null, true])
    expect(() => workingSetBudget(1, 1, false, 0, invalid as number)).toThrow('Invalid GPU working budget')
})
test('the renderer receives a host budget without preallocating or changing other cache budgets', () => {
  let allocations = 0
  const driver = { scratchBytes: 0, create() { allocations++; throw Error('Unexpected allocation') } } as unknown as Driver
  const baseline = new GpuRenderer(driver).memoryPolicy()
  const configured = new GpuRenderer(driver, true, true, undefined, false, false, 4096).memoryPolicy()
  expect(configured).toEqual({ ...baseline, workingBudgetBytes: 4_294_967_296 })
  expect(allocations).toBe(0)
})

const nativeOutput = { driverName: 'webgpu', managed: true, hdr: false, readback: false, present: true }
test('native navigation admission depends on actual SDR output, not a scene display/capture hint', () => {
  expect(usesNativeNavigationWorkingBudget('1', nativeOutput)).toBe(true)
  expect(usesNativeNavigationWorkingBudget('1', { ...nativeOutput, softwareRaster: false })).toBe(true)
  for (const flag of [undefined, null, false, true, 1, '0', 'true', '01'])
    expect(usesNativeNavigationWorkingBudget(flag, nativeOutput)).toBe(false)
})
test.each([
  { driverName: 'webgl2' }, { driverName: undefined }, { managed: false }, { managed: undefined },
  { hdr: true }, { hdr: undefined }, { readback: true }, { readback: undefined }, { readback: 0 },
  { present: false }, { present: undefined }, { present: 1 }, { softwareRaster: true }, { softwareRaster: 'false' },
])('native navigation budget rejects unknown/non-display output boundary %j', excluded => {
  expect(usesNativeNavigationWorkingBudget('1', { ...nativeOutput, ...excluded })).toBe(false)
})

/** Execute the real render entry through its budget decision, then stop at
 * preparation before any allocation/shader work. This is admission evidence,
 * not a GPU memory or pixel test. */
async function observedBudget(flag: string | undefined, {
  capture = false, coherent = true, readback = false, present = true, hdr = false,
  managed = true, driverName = 'webgpu', software = false, sceneExtra = {}, configured,
  width = 1710, height = 1776,
}: { capture?: boolean; coherent?: boolean; readback?: boolean; present?: boolean; hdr?: boolean;
  managed?: boolean; driverName?: string; software?: boolean; sceneExtra?: Partial<GpuScene>;
  configured?: number; width?: number; height?: number } = {}) {
  vi.stubEnv('VITE_DESIGN_NATIVE_NAVIGATION', flag)
  const stop = Error('budget observed before GPU preparation'), prepare = vi.fn(async () => { throw stop }), create = vi.fn()
  const driver = { name: driverName, managed, hdr, captureDisplay: capture, scratchBytes: 0,
    create, prepareScene: prepare } as unknown as Driver
  const renderer = new GpuRenderer(driver, true, false, undefined, false, false, configured)
  const scene = { version: 7, width, height, extent: { x: 0, y: 0, w: width, h: height },
    view: { x: 0, y: 0, zoom: 64 }, transparent: false, background: '#fff', grid: false,
    nodes: {}, roots: [], vertices: [], curves: [], coherentSamples: coherent, floatCompositing: managed,
    softwareRaster: software, ...sceneExtra } as GpuScene
  await expect(renderer.render(scene, readback, present)).rejects.toBe(stop)
  expect(prepare).toHaveBeenCalledOnce(); expect(create).not.toHaveBeenCalled()
  return renderer.memoryPolicy()
}

test('coherent resident and bitmap presentation use the existing native working strategy consistently', async () => {
  const expected = workingSetBudget(1710, 1776, true)
  for (const capture of [false, true]) {
    const budget = await observedBudget('1', { capture })
    expect(budget.workingBudgetBytes).toBe(expected)
    // GUI/interaction residency is an independent existing policy.
    expect(budget.interactionBudgetBytes).toBe((capture ? 512 : 64) * 1024 * 1024)
  }
  for (const sceneExtra of [{ resolve: { width: 1710, height: 1776, offsetX: 0, offsetY: 0, scale: 1 } },
    { presentation: { width: 1710, height: 1776, offsetX: 0, offsetY: 0, scale: 1 } }])
    expect((await observedBudget('1', { sceneExtra })).workingBudgetBytes).toBe(expected)
  expect((await observedBudget('1', { width: 5120, height: 2880 })).workingBudgetBytes)
    .toBe(workingSetBudget(5120, 2880, true))
})

test('flag-off scene hints, readback/export transport, HDR, software and other drivers retain the same uncapped default working budget', async () => {
  const hints = { displayTentRadius: true, displayImageSource: true, nativeInteraction: true }
  expect((await observedBudget(undefined, { capture: true, sceneExtra: hints })).workingBudgetBytes).toBe(UNLIMITED_GPU_WORKING_BUDGET_BYTES)
  for (const excluded of [{ readback: true }, { present: false }, { hdr: true }, { managed: false },
    { software: true }, { driverName: 'webgl2' }])
    expect((await observedBudget('1', { ...excluded, sceneExtra: hints })).workingBudgetBytes).toBe(UNLIMITED_GPU_WORKING_BUDGET_BYTES)
  expect((await observedBudget('1', { readback: true,
    sceneExtra: { resolve: { width: 1710, height: 1776, offsetX: 0, offsetY: 0, scale: .5 } } })).workingBudgetBytes)
    .toBe(UNLIMITED_GPU_WORKING_BUDGET_BYTES)
})

test('noncoherent captures and ordinary outputs share the uncapped default budget', async () => {
  for (const flag of [undefined, '0', '1']) for (const readback of [false, true])
    expect((await observedBudget(flag, { capture: true, coherent: false, readback })).workingBudgetBytes)
      .toBe(workingSetBudget(1710, 1776, true))
  expect((await observedBudget(undefined, { capture: false, coherent: false })).workingBudgetBytes).toBe(UNLIMITED_GPU_WORKING_BUDGET_BYTES)
})

test('explicit host limits still override new native display admission without changing cache policies or preallocating', async () => {
  for (const configured of [256, 512, 1024, 4096, 16384]) {
    const budget = await observedBudget('1', { configured })
    expect(budget.workingBudgetBytes).toBe(configured * 1024 * 1024)
    expect(budget.interactionBudgetBytes).toBe(64 * 1024 * 1024)
  }
  expect((await observedBudget('1', { configured: 0 })).workingBudgetBytes).toBe(UNLIMITED_GPU_WORKING_BUDGET_BYTES)
})


test('default uncapped allocation boundary stays finite and explicit host limits remain valid', () => {
  const MiB = 1024 * 1024
  for (const [configured, budget] of [[undefined, UNLIMITED_GPU_WORKING_BUDGET_BYTES], [0, UNLIMITED_GPU_WORKING_BUDGET_BYTES], [256, 256 * MiB], [4096, 4096 * MiB], [16384, 16384 * MiB]] as const) {
    const driver = { scratchBytes: 0 } as unknown as Driver
    const renderer = new GpuRenderer(driver, true, true, undefined, false, false, configured) as any
    expect(renderer.memoryPolicy().workingBudgetBytes).toBe(budget)
    renderer.bytes = budget - 16
    expect(renderer.overBudget(16)).toBe(false)
    expect(renderer.overBudget(17)).toBe(true)
    expect(renderer.lastBudgetFailure.budgetBytes).toBe(budget)
    expect(() => renderer.overBudget(-1)).toThrow('无效的 GPU 分配字节数')
  }
})
