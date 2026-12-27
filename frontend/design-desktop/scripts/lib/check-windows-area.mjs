// Probe the actual Windows area entry point and compare its width/product
// arithmetic against the independent rational corpus on the same device.
import { readFile } from 'node:fs/promises'
import { areaCoverageSource, areaEntryPoints } from '../../../design-client/src/kernel/gpu/area-wgsl.ts'
import { windowsAreaSource } from '../../../design-client/src/kernel/gpu/wgsl-specialization.ts'

export async function checkWindowsArea(page, probe) {
  const root = new URL('../../../../design-studio/crates/design-gpu-packet/shaders/', import.meta.url)
  const read = name => readFile(new URL(name, root), 'utf8')
  const reference = areaCoverageSource(...await Promise.all(
    ['vector.wgsl', 'coverage64.wgsl', 'sample-coverage.wgsl', 'area.wgsl'].map(read),
  )) + areaEntryPoints
  const compact = windowsAreaSource(reference, await read('../../design-gpu/src/dx12/coverage64.wgsl'))
  if (reference === compact) throw Error('Area specialization was not applied')
  const vectors = JSON.parse(await read('../../../../testing/fixtures/design/coverage-vectors.json')).cases
  if (!vectors.length || vectors.some(row => row.words.length !== 16)) throw Error('Unexpected coverage corpus')
  return page.evaluate(async ({ probe, reference, compact, vectors }) => {
    const adapter = await navigator.gpu?.requestAdapter(probe && { powerPreference: probe.powerPreference })
    if (adapter?.info.isFallbackAdapter !== false || (probe && (adapter.info.vendor !== probe.vendor ||
      adapter.info.architecture !== probe.architecture))) throw Error('Expected physical area adapter')
    const device = await adapter.requestDevice()
    try {
      const buffer = (data, usage) => {
        const result = device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST })
        device.queue.writeBuffer(result, 0, data)
        return result
      }
      const params = new Float32Array(256)
      params.set([0, 0, 64, 8], 40)
      // [0.375,63.75) x [0.25,7.875), with the four endpoint residuals
      // encoded as little-endian binary64 in numeric u16 lanes.
      const endpoint = value => [...new Uint16Array(new Float64Array([value]).buffer)]
      const records = new Float32Array([1, 0, 64, 8, 0, 63, 0, 1, 0, 7, 0, 1,
        ...endpoint(0.375), ...endpoint(-0.25), ...endpoint(0.25), ...endpoint(-0.125)])
      const uniform = buffer(params, GPUBufferUsage.UNIFORM)
      const curves = buffer(records, GPUBufferUsage.STORAGE)
      const output = device.createTexture({ size: [64, 8], format: 'r32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC })
      const readback = device.createBuffer({ size: 2048, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
      const builds = []
      for (const code of [reference, compact]) {
        const started = performance.now()
        const module = device.createShaderModule({ code })
        const pipeline = await device.createRenderPipelineAsync({
          layout: 'auto', vertex: { module, entryPoint: 'areaQuad' },
          fragment: { module, entryPoint: 'areaFragment', targets: [{ format: 'r32float' }] },
        })
        builds.push(Math.round(performance.now() - started))
        const encoder = device.createCommandEncoder()
        const pass = encoder.beginRenderPass({ colorAttachments: [
          { view: output.createView(), loadOp: 'clear', storeOp: 'store' },
        ] })
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: uniform } }, { binding: 4, resource: { buffer: curves } },
        ] }))
        pass.draw(3)
        pass.end()
        encoder.copyTextureToBuffer({ texture: output }, { buffer: readback, bytesPerRow: 256 }, [64, 8])
        device.queue.submit([encoder.finish()])
        await readback.mapAsync(GPUMapMode.READ)
        const values = new Float32Array(readback.getMappedRange())
        for (let i = 0; i < values.length; i++) {
          const x = i % 64, y = i >> 6
          const expected = (x === 0 ? 0.625 : x === 63 ? 0.75 : 1) * (y === 0 ? 0.75 : y === 7 ? 0.875 : 1)
          if (values[i] !== expected) throw Error('Incorrect Windows fractional rectangle')
        }
        readback.unmap()
      }
      const inputs = buffer(Uint32Array.from(vectors.flatMap(row => row.words)), GPUBufferUsage.STORAGE)
      const bytes = vectors.length * 4
      const outputs = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC })
      const bits = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
      const module = device.createShaderModule({ code: compact + `
@group(0) @binding(1) var<storage,read> inputs:array<u32>;
@group(0) @binding(2) var<storage,read_write> outputs:array<u32>;
@compute @workgroup_size(64) fn oracle(@builtin(global_invocation_id) id:vec3<u32>){
 if(id.x>=arrayLength(&outputs)){return;}
 let base=id.x*16u;
 let x=cvWidth(inputs[base+9u],vec2<u32>(inputs[base+1u],inputs[base+2u]),vec2<u32>(inputs[base+3u],inputs[base+4u]));
 var value=cvScaled(x.xy,x.z+3u);
 if(inputs[base]!=0u){
  let y=cvWidth(inputs[base+10u],vec2<u32>(inputs[base+5u],inputs[base+6u]),vec2<u32>(inputs[base+7u],inputs[base+8u]));
  value=cvProduct(x,y);
 }
 outputs[id.x]=bitcast<u32>(value);
}` })
      const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'oracle' } })
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginComputePass()
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
        { binding: 1, resource: { buffer: inputs } }, { binding: 2, resource: { buffer: outputs } },
      ] }))
      pass.dispatchWorkgroups(Math.ceil(vectors.length / 64))
      pass.end()
      encoder.copyBufferToBuffer(outputs, 0, bits, 0, bytes)
      device.queue.submit([encoder.finish()])
      await bits.mapAsync(GPUMapMode.READ)
      const actual = new Uint32Array(bits.getMappedRange())
      if (vectors.some((row, index) => actual[index] !== row.expected)) throw Error('Windows area oracle mismatch')
      bits.unmap()
      return { cases: vectors.length, rectanglePixelsPerProgram: 512, buildMs: builds }
    } finally { device.destroy() }
  }, { probe, reference, compact, vectors })
}
