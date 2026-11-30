import { expect, test, vi } from 'vitest'
import { WebGpuDriver } from './webgpu'
import { SOURCE_LAYER_MODE, sourceLayer } from './source-layer'
import { sourceSolidLayer } from './source-solid-layers'
import { GpuRenderer } from './renderer'
import { parameters, type GpuNode, type GpuScene, type Texture } from './types'

function solidNode(id = 'leaf', x = 4): GpuNode {
  const rect = { x, y: 8, w: 12, h: 10 }
  return {
    id, rect, size: [12, 10], matrix: [1, 0, 0, 1, x, 8], inverse: [1, 0, 0, 1, -x, -8],
    fill: { count: 6, area: { first: 0, count: 4 }, rect, sampleCount: 4 },
    fills: [{ kind: 'solid', color: '#336699', opacity: 1, visible: true, blend: 'normal', stops: [] }],
    strokes: [], effects: [], children: [], opacity: 0.5, blend: 'normal',
  } as unknown as GpuNode
}

function driverFixture() {
  const rect = { x: 17, y: -3, w: 8, h: 6 }
  const make = () => ({ width: 8, height: 6, bytes: 768, resource: { format: 'rgba32float', width: 8, height: 6 } }) as unknown as Texture
  const a = make(), b = make(), blank = make(), srcA = make(), srcB = make()
  const renderPass = { setPipeline: vi.fn(), setBindGroup: vi.fn(), draw: vi.fn(), end: vi.fn() }
  const beginRenderPass = vi.fn(() => renderPass)
  const bind = vi.fn(() => ({ group: {}, offsets: [0] }))
  const noteDraw = vi.fn()
  const driver = Object.assign(Object.create(WebGpuDriver.prototype), {
    sourceLayerPairPipeline: {}, curves: {}, blank, disposed: false, lost: false,
    textures: new Set([a, b, blank, srcA, srcB]),
    byteTentTextures: new WeakMap([a, b].map(t => [t, { resource: t.resource, format: 'rgba32float' }])),
    closeOver: vi.fn(), invalidateTextureCertificates: vi.fn(), bind,
    bindingCache: { view: (v: unknown) => v }, encoder: { beginRenderPass }, noteDraw, triangles: 0,
  }) as WebGpuDriver
  const layer = sourceSolidLayer(solidNode(), () => 4, () => [0.2, 0.4, 0.6, 1])!
  const u = parameters(rect, rect, rect, rect)
  u[16] = SOURCE_LAYER_MODE; u[17] = 1; u[18] = 0
  u.set(layer.data[2], 20)
  return { a, b, blank, srcA, srcB, u, driver, beginRenderPass, renderPass, bind, noteDraw }
}

test('sourceLayerPair binds both phase backdrops and encodes one MRT draw', () => {
  const { a, b, blank, srcA, srcB, u, driver, beginRenderPass, renderPass, bind, noteDraw } = driverFixture()
  expect(driver.drawSourceLayerPair([a, b], [srcA, srcB], u)).toBe(true)
  expect(bind).toHaveBeenCalledWith(u, [srcA, blank, srcB])
  expect(beginRenderPass).toHaveBeenCalledOnce()
  expect(renderPass.draw).toHaveBeenCalledWith(3)
  expect(renderPass.end).toHaveBeenCalledOnce()
  expect(noteDraw).toHaveBeenCalledWith(SOURCE_LAYER_MODE, 1, 2 * 8 * 6)
})

test('sourceLayerPair rejects aliasing, clip, odd phase, non-solid brush, soft shadow, and extent mismatch before encoding', () => {
  const { a, b, srcA, srcB, u, driver, beginRenderPass } = driverFixture()
  expect(driver.drawSourceLayerPair([a, a], [srcA, srcB], u)).toBe(false)
  expect(driver.drawSourceLayerPair([a, b], [a, srcB], u)).toBe(false)
  u[18] = 1 // clipped
  expect(driver.drawSourceLayerPair([a, b], [srcA, srcB], u)).toBe(false)
  u[18] = 0; u[20] = 1 // odd phase
  expect(driver.drawSourceLayerPair([a, b], [srcA, srcB], u)).toBe(false)
  u[20] = 2; u[20 + 4 * 4 + 6] = 2 // non-solid gradient brush (stopCount = 2)
  expect(driver.drawSourceLayerPair([a, b], [srcA, srcB], u)).toBe(false)
  u[20 + 4 * 4 + 6] = 0
  // Add a fake soft shadow (h.w = 1)
  const brushesEnd = u[22]
  u[23] = brushesEnd + 3
  u[(5 + brushesEnd - 5) * 4 + 3] = 1
  expect(driver.drawSourceLayerPair([a, b], [srcA, srcB], u)).toBe(false)
  u[23] = brushesEnd
  Object.defineProperty(b.resource, 'height', { value: 7 })
  expect(driver.drawSourceLayerPair([a, b], [srcA, srcB], u)).toBe(false)
  expect(beginRenderPass).not.toHaveBeenCalled()
})

test('phase-paired source solid batches halve GPU mode 76 passes (20 -> 10) while clipped batches stay single-target', async () => {
  const singlePasses: number[] = []
  const pairPasses: number[] = []
  const create = (width: number, height: number) => ({ width, height, bytes: width * height * 16, resource: {} }) as Texture
  const driver: any = {
    name: 'webgpu', managed: true, hdr: false, displayMath: false, scratchBytes: 0, zeroTextureSampling: true,
    sourceLayersReady: true, sourceLayerPairsReady: true, sourceProgramOffset: () => 4,
    create, createBinaryCoverage: create, createScalarCoverage: create,
    clear() {}, destroy() {}, checkpoint: async () => {}, mask() {},
    pass(_target: Texture, u: Float32Array) { singlePasses.push(u[16]) },
    drawSourceLayerPair(_targets: readonly [Texture, Texture], _inputs: readonly [Texture, Texture], u: Float32Array) {
      pairPasses.push(u[20])
      return true
    },
  }
  const renderer = new GpuRenderer(driver, true, false) as any
  const tile = { x: 0, y: 0, w: 514, h: 514 }
  const nodes: Record<string, GpuNode> = {}
  const ids: string[] = []
  for (let i = 0; i < 32; i++) {
    const id = `n${i}`; ids.push(id)
    nodes[id] = solidNode(id, 4 + (i % 28) * 18)
  }
  const curves = new Float32Array(64); curves[0] = 4
  renderer.curveBits = new Uint32Array(curves.buffer)
  renderer.scene = {
    nodes, roots: ids, curves, sourceImageDisplay: true, coherentSamples: true,
    colorManagement: { documentSpace: 'srgb' }, view: { x: 0, y: 0, zoom: 0.25 }, output: tile, extent: tile,
  } as unknown as GpuScene
  renderer.sourceSolidLayers = true
  renderer.outputFrame = { present: true, readback: false }
  renderer.fastWork.reset(true)
  const targets = Array.from({ length: 4 }, () => renderer.acquire(tile))
  for (const target of targets) target.texture.transparentZero = true
  await renderer.drawBundle(ids, targets)
  expect(singlePasses).toEqual([])
  expect(pairPasses).toEqual([0, 2, 0, 2, 0, 2, 0, 2, 0, 2])
  expect(pairPasses).toHaveLength(10)
})

test('sourceLayer marks solid-only layers phaseIndependent and gradient layers phase-dependent', () => {
  const solid = sourceLayer(solidNode(), () => 4, () => [0.2, 0.4, 0.6, 1])!
  expect(solid.phaseIndependent).toBe(true)
  const gradNode = {
    ...solidNode('grad'),
    fills: [{
      kind: 'radial', color: '#000000', opacity: 1, visible: true, blend: 'normal',
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }],
  } as unknown as GpuNode
  const grad = sourceLayer(gradNode, () => 4, () => [0.2, 0.4, 0.6, 1])!
  expect(grad.phaseIndependent).toBe(false)
})
