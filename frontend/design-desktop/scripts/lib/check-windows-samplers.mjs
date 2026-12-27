// Real Dawn/DXC readback of both Windows program shapes. Use the shared
// vector source, coverage routing and the same flags as PaintBindings.
import { readFile } from 'node:fs/promises'
import { scalarCoverageSource } from '../../../design-client/src/kernel/gpu/scalar-coverage.ts'
import { compositorSpecialization, translatorSamplingSource } from '../../../design-client/src/kernel/gpu/wgsl-specialization.ts'
import { WINDOWS_FILL, WINDOWS_IMAGE, withWindowsPaint } from '../../../design-client/src/kernel/gpu/windows-paint.ts'
import { WINDOWS_NORMAL_BACKDROP, withNormalBackdrop } from '../../../design-client/src/kernel/gpu/windows-normal-backdrop.ts'

export async function checkWindowsSamplers(page, probe) {
  const root = new URL('../../../../design-studio/crates/design-gpu-packet/shaders/', import.meta.url)
  const read = name => readFile(new URL(name, root), 'utf8')
  const source = scalarCoverageSource([
    'const BYTE_SURFACE:bool=false;',
    await read('sampling.wgsl'),
    'fn rationalBlur(point:vec2<f32>,axis:vec2<f32>)->vec4<f32>{return vec4<f32>(0);}',
    await read('vector.wgsl'),
  ].join('\n')) + `
@fragment fn blendProbe(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{
 let a=textureLoad(sourceA,vec2<i32>(p.xy),0);
 let b=textureLoad(sourceA,vec2<i32>(15-i32(p.x),i32(p.y)),0);
 return over(vec4<f32>(a.xyz,u(10).y),vec4<f32>(b.xyz,u(10).z),i32(u(10).x));
}
@fragment fn materialProbe(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{
 return materialSample(p.xy,u(10).xy);
}
@fragment fn pointProbe(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{
 return coverage_smp_A(p.xy+u(10).xy,u(1));
}
@fragment fn indexProbe(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{
 return coverage_smpIndex_A(p.xy-0.5+u(10).xy,u(1));
}`
  const control = translatorSamplingSource(source)
  const optimized = translatorSamplingSource(source, true)
  if (control === optimized) throw Error('Managed sampling was not specialized')
  // Reverse the order on a fresh device. The driver may retain programs
  // between devices, so timing is informational and never a correctness gate.
  async function compare(programs, backdropEntries, paint = false) {
    return page.evaluate(async ({ sources, backdropEntries, paint, probe }) => {
      const adapter = await navigator.gpu?.requestAdapter(probe && { powerPreference: probe.powerPreference })
      if (adapter?.info.isFallbackAdapter !== false) throw Error('Hardware WebGPU required')
      if (probe && (adapter.info.vendor !== probe.vendor || adapter.info.architecture !== probe.architecture))
        throw Error('Unexpected Windows sampler GPU')
      const device = await adapter.requestDevice()
      const size = { width: 16, height: 4 }
      const format = 'rgba32float'
      const pixels = Float32Array.from({ length: 256 }, (_, i) => ((i * 31) % 113 - 56) / 16)
      const integers = new Uint32Array(pixels.buffer)
      const reference = []
      const buildMs = []
      try {
        const groupLayout = device.createBindGroupLayout({ entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          ...(backdropEntries ? [1, 2, 3, 5] : [1]).map(binding =>
            ({ binding, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } })),
        ] })
        const layout = device.createPipelineLayout({ bindGroupLayouts: [groupLayout] })
        const input = device.createTexture({ size, format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })
        device.queue.writeTexture({ texture: input }, pixels, { bytesPerRow: 256 }, size)
        const output = device.createTexture({ size, format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC })
        const params = new Float32Array(256)
        params.set([0, 0, 16, 4], 4)
        params[240] = 1
        params.set([9, 19], 254)
        const uniform = device.createBuffer({ size: 1024, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
        const result = device.createBuffer({ size: pixels.byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
        const entries = [{ binding: 0, resource: { buffer: uniform } }, { binding: 1, resource: input.createView() }]
        if (backdropEntries) {
          // Keep negative and extended RGB. Vary the two alpha exits, fully
          // opaque base replacement, partial coverage and a separate clip.
          const values = [0, .125, .375, .5, .75, 1, 1]
          for (const binding of [1, 2, 3, 5]) {
            const samples = pixels.map((v, i) => i % 4 === 3 ? values[((i >> 2) + binding) % values.length] : v / binding)
            if (paint && binding === 5) {
              // sourceD carries either an exact bilinear coordinate or two
              // gradient stop indices and a mix weight on this lattice.
              for (let i = 0; i < samples.length; i += 4) samples.set([0, 1, i / samples.length, .375], i)
            }
            const texture = binding === 1 ? input : device.createTexture({ size, format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })
            device.queue.writeTexture({ texture }, samples, { bytesPerRow: 256 }, size)
            if (binding !== 1) entries.push({ binding, resource: texture.createView() })
          }
          for (const slot of [8, 12, 188]) params.set([0, 0, 16, 4], slot)
        }
        const group = device.createBindGroup({ layout: groupLayout, entries })
        for (const [variant, code] of sources.entries()) {
          const start = performance.now()
          const module = device.createShaderModule({ code })
          const stages = paint ? backdropEntries[variant] : backdropEntries ? [backdropEntries[variant]] : ['materialProbe', 'pointProbe', 'indexProbe', 'blendProbe']
          const builds = await Promise.allSettled(stages.map(entryPoint =>
            device.createRenderPipelineAsync({ layout, vertex: { module, entryPoint: 'quad' },
              fragment: { module, entryPoint, targets: [{ format }] } })))
          const pipelines = builds.map(build => {
            if (build.status !== 'fulfilled') throw Error('Windows sampler pipeline rejected')
            return build.value
          })
          buildMs.push(Math.round(performance.now() - start))
          let index = 0
          function* samples(stage) {
            if (paint) {
              for (const kind of stage === 0 ? [0, 1, 2, 4, 5] : [3])
                for (const opacity of [.5, 1]) yield [kind, opacity, 0]
              return
            }
            if (backdropEntries) {
              for (let flags = 0; flags < 32; flags++) yield [flags, 0, 0]
              return
            }
            const blend = stage === 3
            const cases = blend
              ? [...Array.from({ length: 20 }, (_, mode) => [mode, .625, .75]), [0, 0, .5], [0, 1, 0], [12, .33333334, .99999994], [15, .03125, .7]]
              : [[0, 0], [0.25, -0.75], [-1.125, 0.5], [0.03, 1.99], [2 ** -18, .99999], [-.125, 2 ** -20]]
            for (const [x, y, z = 0] of cases) {
              yield [x, y, z]
            }
          }
          for (const [stage, pipeline] of pipelines.entries()) {
            for (const [x, y, z] of samples(stage)) {
              if (paint) {
                params.set([0, 0, 16, 4], 0)
                params.set([2, 0, 1, 0, 1, 0, 0, 1, 0, 0, 16, 4], 16)
                params.set([x, .25, .75, .625, y, 0, 0, 2], 28)
                params.set([0, .75, .5, .25, 1, .25, .5, .875], 52)
                params.set([.625, .875], 208)
                params[241] = 1
              } else if (backdropEntries) {
                params[4] = x & 1 ? -.375 : 0
                params[9] = x & 1 ? .25 : 0
                params.set([25, 0, x & 2 ? .625 : 1, (x >> 2) & 1], 16)
                params.set([.1, .33, .7, (x >> 3) & 1, (x >> 4) & 1], 36)
              } else params.set([x, y, z], 40)
              device.queue.writeBuffer(uniform, 0, params)
              const encoder = device.createCommandEncoder()
              const pass = encoder.beginRenderPass({ colorAttachments: [
                { view: output.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] },
              ] })
              pass.setPipeline(pipeline)
              pass.setBindGroup(0, group)
              pass.draw(3)
              pass.end()
              encoder.copyTextureToBuffer({ texture: output }, { buffer: result, bytesPerRow: 256 }, size)
              device.queue.submit([encoder.finish()])
              await result.mapAsync(GPUMapMode.READ)
              const words = new Uint32Array(result.getMappedRange().slice(0))
              result.unmap()
              if (backdropEntries && (!words.some(Boolean) || !new Float32Array(words.buffer).every(Number.isFinite)))
                throw Error('Invalid Windows backdrop output')
              if (!backdropEntries && stage !== 3 && !x && !y && !words.every((word, i) => word === integers[i]))
                throw Error('Integer sample differs from source')
              if (!variant) reference.push(words)
              else if (!words.every((word, i) => word === reference[index][i])) throw Error('Windows sampling mismatch')
              index++
            }
          }
        }
        return { cases: reference.length, floatWords: reference.length * pixels.length, buildMs }
      } finally {
        device.destroy()
      }
    }, { sources: programs, backdropEntries, paint, probe })
  }
  const forward = await compare([control, optimized])
  const reverse = await compare([optimized, control])
  const variant = withNormalBackdrop(optimized)
  if (!variant) throw Error('Missing normal backdrop variant')
  const requests = [25, WINDOWS_NORMAL_BACKDROP].map(COMPOSITOR_MODE => ({ entryPoint: 'fragment', constants: { COMPOSITOR_MODE } }))
  const module = compositorSpecialization(variant, requests)
  const entries = requests.map(({ entryPoint, constants }) => module.entry(entryPoint, constants).entryPoint)
  if (entries.includes('fragment') || entries[0] === entries[1]) throw Error('Missing backdrop specialization')
  const pair = [module.code, module.code]
  const backdrop = await compare(pair, entries)
  const reversed = await compare(pair, [...entries].reverse())
  const split = withWindowsPaint(optimized)
  if (!split) throw Error('Missing Windows paint specialization')
  const paints = [2, WINDOWS_FILL, WINDOWS_IMAGE].map(COMPOSITOR_MODE => ({ entryPoint: 'fragment', constants: { COMPOSITOR_MODE } }))
  const built = compositorSpecialization(split, paints)
  const [original, fill, image] = paints.map(({ constants }) => built.entry('fragment', constants).entryPoint)
  if ([original, fill, image].includes('fragment') || new Set([original, fill, image]).size !== 3) throw Error('Incomplete Windows paint specialization')
  const painted = await compare([built.code, built.code], [[original, original], [fill, image]], true)
  return {
    paintCases: painted.cases,
    paintWords: painted.floatWords,
    backdropCases: backdrop.cases + reversed.cases,
    backdropWords: backdrop.floatWords + reversed.floatWords,
    backdropControlFirstMs: backdrop.buildMs,
    backdropNormalFirstMs: reversed.buildMs,
    cases: forward.cases + reverse.cases,
    floatWords: forward.floatWords + reverse.floatWords,
    controlThenOptimizedMs: forward.buildMs,
    optimizedThenControlMs: reverse.buildMs,
  }
}
