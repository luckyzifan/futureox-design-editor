import { afterEach, expect, test, vi } from 'vitest'
import { WebGpuDriver } from './webgpu'
import { parameters, type Texture } from './types'

afterEach(() => {vi.unstubAllGlobals();vi.unstubAllEnvs();vi.restoreAllMocks()})

/** Real prepareFilters/pass dispatch, with an attachment-write emulator.
 * Shader arithmetic is deliberately not emulated or claimed GPU-validated:
 * arbitrary reducer result bits exercise only clear/load/channel semantics. */
async function fixture(timed = false, canvas = false, rejectRgba = false) {
  vi.stubGlobal('OffscreenCanvas', class { constructor(readonly width: number, readonly height: number) {} })
  const descriptors: any[] = [], bindings: any[] = [], passes: any[] = [], commands: string[] = []
  const reducerBits = new Uint32Array([0x80000000, 0x00000001, 0xbf123456, 0x3f800000])
  const pixels = new Uint32Array([11, 22, 33, 44])
  const uniformBuffer = {}, curves = {}
  const texture = (): Texture => ({ width: 16, height: 12, bytes: 16 * 12 * 16,
    resource: { createView: () => ({}) } as unknown as GPUTexture })
  const target = texture(), source = texture()
  const driver = Object.assign(new WebGpuDriver(true), {
    managed: true, displayFilters: false, canvasBlurRequested: canvas, device: {
      pushErrorScope() {}, popErrorScope: async () => null,
      createShaderModule: (descriptor: any) => ({ ...descriptor, getCompilationInfo: async () => ({ messages: [] }) }),
      createPipelineLayout: (descriptor: any) => descriptor,
      createRenderPipelineAsync: async (descriptor: any) => {
        descriptors.push(descriptor)
        if(rejectRgba&&descriptor.fragment.entryPoint==='fragmentRgba')throw Error('Unsupported RGBA candidate')
        return descriptor
      },
      createBindGroup: (descriptor: any) => { bindings.push(descriptor); return descriptor },
    }, layout: {}, curves, uniform: () => ({ buffer: uniformBuffer, offset: 0, size: 1024 }), blank: texture(),
    filterPipelines: [], timingQueries: timed ? {} : undefined, timingRows: [],
    encoder: { beginRenderPass(descriptor: any) {
      const record = { descriptor, channels: [] as number[], ended: false }; passes.push(record)
      commands.push('begin')
      if (descriptor.colorAttachments[0].loadOp === 'clear') pixels.fill(0)
      let pipeline: any, bound: any
      return {
        setPipeline(value: any) { pipeline = value },
        setBindGroup(_index: number, group: any) { if (bound) expect(group).toBe(bound); bound = group },
        setScissorRect() {},
        draw(vertices: number) {
          expect(vertices).toBe(3)
          const channel = pipeline.fragment.constants?.FILTER_CHANNEL
          const attachment = pipeline.fragment.targets[0]
          expect(attachment.blend).toBeUndefined()
          const mask = attachment.writeMask ?? 15
          record.channels.push(channel); commands.push(`draw:${channel}`)
          for (let c = 0; c < 4; c++) if (mask & (1 << c)) pixels[c] = reducerBits[channel??c]
        },
        end() { record.ended = true; commands.push('end') },
      }
    } },
  }) as any
  await driver.prepareFilters()
  const u = parameters({ x: 0, y: 0, w: 16, h: 12 }); u[16] = 22; u[36] = 18.393984
  return { driver, target, source, u, descriptors, bindings, passes, pixels, reducerBits, commands }
}

test('canvas setup prepares only the preferred RGBA, alpha and scalar variants and reuses them',async()=>{
  const f=await fixture(false,true)
  expect(f.descriptors).toHaveLength(8)
  await f.driver.prepareFilters();expect(f.descriptors).toHaveLength(8)
  f.u[36]=2;f.u[39]=2
  f.driver.pass(f.target,f.u,[f.source])
  expect(f.passes).toHaveLength(1);expect(f.pixels).toEqual(f.reducerBits)
  f.driver.pass(f.target,f.u,[f.source],undefined,8)
  expect(f.passes).toHaveLength(2);expect(f.passes[1].channels).toEqual([3])
  expect([...f.pixels]).toEqual([0,0,0,f.reducerBits[3]])
  expect(f.driver.canvasBlurPasses).toBe(2)
  f.target.scalarCoverage=true;f.driver.pass(f.target,f.u,[f.source],undefined,8)
  expect(f.passes[2].channels).toEqual([3]);expect(f.driver.canvasBlurPasses).toBe(3)
})

test.each(['disabled','failed'])('canvas %s RGBA path keeps four-channel fallback and alpha writes',async mode=>{
  if(mode==='disabled')vi.stubEnv('VITE_DESIGN_CANVAS_BLUR_RGBA','0')
  vi.spyOn(console,'warn').mockImplementation(()=>{})
  const f=await fixture(false,true,mode==='failed')
  expect(f.descriptors).toHaveLength(mode==='failed'?11:10)
  f.u[36]=2;f.u[39]=2
  f.driver.pass(f.target,f.u,[f.source])
  expect(f.passes[0].channels).toEqual([0,1,2,3]);expect(f.pixels).toEqual(f.reducerBits)
  f.driver.pass(f.target,f.u,[f.source],undefined,8)
  expect(f.passes[1].channels).toEqual([3]);expect([...f.pixels]).toEqual([0,0,0,f.reducerBits[3]])
})

test('exact RGBA axis keeps four bit-identical channel writes in one clear/store pass', async () => {
  const fused = await fixture(), reference = await fixture(true)
  fused.driver.pass(fused.target, fused.u, [fused.source])
  reference.driver.pass(reference.target, reference.u, [reference.source])
  expect(fused.descriptors.slice(0, 4).map(d => d.fragment.targets[0].writeMask)).toEqual([1, 2, 4, 8])
  expect(fused.descriptors.slice(0, 4).map(d => d.fragment.constants.FILTER_CHANNEL)).toEqual([0, 1, 2, 3])
  expect(fused.passes).toHaveLength(1)
  expect(fused.passes[0].channels).toEqual([0, 1, 2, 3])
  expect(fused.passes[0].descriptor.colorAttachments[0]).toMatchObject({ loadOp: 'clear', storeOp: 'store' })
  expect(fused.pixels).toEqual(reference.pixels)
  expect(fused.pixels).toEqual(fused.reducerBits)
  expect(fused.bindings).toHaveLength(1)
  expect(fused.driver.drawCalls).toBe(4)
  expect(fused.driver.mergedExactFilterPasses).toBe(1)
  expect(fused.commands).toEqual(['begin', 'draw:0', 'draw:1', 'draw:2', 'draw:3', 'end'])
  expect(reference.passes).toHaveLength(4)
  expect(reference.passes.map(p => p.descriptor.colorAttachments[0].loadOp)).toEqual(['clear', 'load', 'load', 'load'])
  expect(reference.passes.every(p => p.descriptor.timestampWrites && p.ended)).toBe(true)
})

test('a proven small Gaussian box may write all four channels through the same scissor', async () => {
  const f = await fixture()
  f.driver.smallExactBoxRequested = true
  await f.driver.prepareFilters()
  const kernel = { ...f.source, resource: { createView: () => ({}) } }
  for (const value of [f.source, f.target]) Object.assign(value.resource as object, { format: 'rgba32float' })
  for (const value of [f.source, f.target, kernel]) f.driver.textures.add(value)
  f.driver.boxKernels.set(kernel, { radius: 4, resource: kernel.resource, width: kernel.width, height: kernel.height })
  const box = { x: -8, y: 9, w: 16, h: 12 }, u = parameters(box, box)
  u[16] = 22
  u.set([4, 0, 0, 1], 36)
  const scissor = { x: 2, y: 3, w: 8, h: 7 }
  f.driver.pass(f.target, u, [f.source, kernel], scissor)
  expect(f.passes[0].channels).toEqual([undefined])
  expect(f.pixels).toEqual(f.reducerBits)
  f.driver.boxKernels.delete(kernel)
  f.driver.pass(f.target, u, [f.source, kernel], scissor)
  expect(f.passes.slice(1).flatMap(p => p.channels)).toEqual([0, 1, 2, 3])
})

test('successive axes end their passes before another texture is written', async () => {
  const f = await fixture()
  f.driver.pass(f.target, f.u, [f.source])
  f.u[37] = 1
  f.driver.pass(f.source, f.u, [f.target])
  expect(f.passes).toHaveLength(2)
  expect(f.passes.every(p => p.ended)).toBe(true)
  expect(f.commands.filter(c => c === 'end')).toHaveLength(2)
  expect(() => f.driver.pass(f.target, f.u, [f.target])).toThrow(/feedback/)
  expect(f.passes).toHaveLength(2)
})

test.each([1, 8, 0])('partial channel mask %i retains the original pass path', async channels => {
  const f = await fixture()
  f.driver.pass(f.target, f.u, [f.source], undefined, channels)
  expect(f.driver.mergedExactFilterPasses).toBe(0)
  expect(f.passes).toHaveLength(channels ? 1 : 0)
})

test.each([false, true])('scissored filtering preserves clearOutside=%s and per-channel load semantics', async clearOutside => {
  const f = await fixture()
  f.driver.pass(f.target, f.u, [f.source], { x: 1, y: 2, w: 3, h: 4 }, 15, undefined, clearOutside)
  expect(f.driver.mergedExactFilterPasses).toBe(0)
  expect(f.passes.map(p => p.descriptor.colorAttachments[0].loadOp)).toEqual([clearOutside ? 'clear' : 'load', 'load', 'load', 'load'])
})

test('scalar alpha uses its original single pipeline, never the RGBA batch', async () => {
  const f = await fixture(); f.target.scalarCoverage = true
  f.driver.pass(f.target, f.u, [f.source], undefined, 8)
  expect(f.driver.mergedExactFilterPasses).toBe(0)
  expect(f.passes).toHaveLength(1)
  expect(f.passes[0].channels).toEqual([3])
})

test('smallExactBox uses straight-line 4-channel WGSL and serves exact export/HDR/interaction without stealing canvasBlur or compiling for shadows', async () => {
  const f = await fixture()
  f.driver.pipelines = { prepare: async () => undefined, register() {} }
  f.driver.modePipelines = new Map([[12, {}]])
  const rect = { x: 0, y: 0, w: 16, h: 12 }
  const gaussianScene = {
    nodes: {
      g: {
        id: 'g', fill: { count: 0 }, fills: [], strokes: [], children: [],
        effects: [{ kind: 'gaussian-blur', visible: true, radius: 4 }],
      },
    },
    integratedBlur: true,
  } as any
  const shadowOnlyScene = {
    nodes: {
      s: {
        id: 's', fill: { count: 0 }, fills: [], strokes: [], children: [],
        effects: [{ kind: 'shadow', visible: true, radius: 4 }],
      },
    },
    integratedBlur: false,
  } as any
  // Shadow-only scenes (e.g. Figma documents with 0 gaussian-blur) never request
  // 4-channel uniform box or smallExactBox shaders.
  await f.driver.prepareScene(shadowOnlyScene, true)
  expect(f.driver.requiresExactBoxFilters).toBe(false)
  expect(f.driver.smallExactBoxRequested).toBe(false)
  // Ordinary canvasBlur display scenes do not block cold startup compiling smallExactBox.
  await f.driver.prepareScene({ ...gaussianScene, canvasBlurApproximation: true }, true)
  expect(f.driver.canvasBlurRequested).toBe(true)
  expect(f.driver.requiresExactBoxFilters).toBe(true)
  expect(f.driver.smallExactBoxRequested).toBe(false)
  // Exact export, HDR, and fixed-mask interaction scenes DO request smallExactBox.
  for (const { displayOnly, hdr, canvasBlur, interactionFixedMask } of [
    { displayOnly: false, hdr: false, canvasBlur: false, interactionFixedMask: false },
    { displayOnly: false, hdr: true, canvasBlur: false, interactionFixedMask: false },
    { displayOnly: true, hdr: false, canvasBlur: true, interactionFixedMask: true },
  ]) {
    f.driver.hdr = hdr
    await f.driver.prepareScene({
      ...gaussianScene,
      canvasBlurApproximation: canvasBlur,
      ...(interactionFixedMask ? { interactionRetained: true, nativeInteraction: true, interactionFixedMask: true } : {}),
    }, displayOnly)
    expect(f.driver.smallExactBoxRequested).toBe(true)
  }
  f.driver.hdr = false
  f.driver.canvasBlurRequested = false
  await f.driver.prepareScene(gaussianScene, false)
  await f.driver.prepareFilters()
  const smallBoxDesc = f.descriptors.find(d => d.fragment?.entryPoint === 'fragmentSmallBox')
  expect(smallBoxDesc).toBeDefined()
  const wgsl: string = smallBoxDesc.fragment.module.code
  expect(wgsl).not.toMatch(/for\s*\(\s*var\s+channel\s*=/)
  expect(wgsl).toContain('smallBoxChannel(point,axis,0u,valid.r')
  expect(wgsl).toContain('smallBoxChannel(point,axis,3u,valid.a')

  const kernel = { ...f.source, resource: { createView: () => ({}) } }
  for (const value of [f.source, f.target]) Object.assign(value.resource as object, { format: 'rgba32float' })
  for (const value of [f.source, f.target, kernel]) f.driver.textures.add(value)
  f.driver.boxKernels.set(kernel, { radius: 8, resource: kernel.resource, width: kernel.width, height: kernel.height })
  // When canvasBlur is off, smallExactBox accelerates exact r<=8 passes for policies 1, 2, 3.
  for (const policy of [1, 2, 3]) {
    const before = f.passes.length
    const u = parameters(rect, rect)
    u[16] = 22
    u.set([8, 0, 0, policy], 36)
    f.driver.pass(f.target, u, [f.source, kernel])
    expect(f.passes.length).toBe(before + 1)
    expect(f.passes[before].channels).toEqual([undefined])
    expect(f.pixels).toEqual(f.reducerBits)
  }
  // When canvasBlur IS active (display canvas), policy 2 (r<=8) MUST keep canvasBlur
  // (canvasUniformBox / canvasBlurRgba) and never be stolen by smallExactBox!
  f.driver.canvasBlurRequested = true
  await f.driver.prepareFilters()
  f.driver.smallExactBoxRequested = true
  const beforeCanvas = f.driver.canvasBlurPasses
  const uCanvas = parameters(rect, rect)
  uCanvas[16] = 22
  uCanvas.set([8, 0, 0, 2], 36)
  f.driver.pass(f.target, uCanvas, [f.source, kernel])
  expect(f.driver.canvasBlurPasses).toBe(beforeCanvas + 1)
})
