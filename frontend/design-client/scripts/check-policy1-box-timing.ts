/** Policy-1 uniform boxes on this machine: byte identity with the direct
 * rational shader, and paired wall time of one horizontal axis. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  initSync,
  rational_box_kernel_rgba,
  certified_box_kernel_rgba,
} from '../src/generated/design-kernel/design_kernel.js'
import { project, runProof, sha256 } from './exact-prefix-proof-utils'

const cases = [
  { name: 'rgba-80', w: 256, h: 16, r: 80, channels: 15 },
  { name: 'rgba-147', w: 367, h: 17, r: 147, channels: 15 },
  { name: 'alpha-120', w: 400, h: 12, r: 120, channels: 8 },
  { name: 'rgba-479', w: 640, h: 8, r: 479, channels: 15 },
] as const

await runProof('policy1-box-timing', [], async (proof) => {
  const wasm = await readFile(join(project, 'public/kernel/design_kernel_bg.wasm'))
  initSync({ module: wasm })
  const fixtures = cases.map((item) => {
    const rgba = Float32Array.from({ length: item.w * item.h * 4 }, (_, i) =>
      item.channels === 15 || i % 4 === 3 ? ((i * 19) % 113) / 112 : 0)
    return {
      ...item,
      origin: [64, 32],
      values: Array.from(new Uint32Array(rgba.buffer)),
      kernel: Array.from(rational_box_kernel_rgba(item.r)),
      certified: Array.from(certified_box_kernel_rgba(item.r)),
    }
  })
  await proof.write('fixtures.json', fixtures.map(({ values: _values, kernel: _kernel, certified: _certified, ...rest }) => rest))
  if (proof.prepareOnly) return { cases: fixtures.length, wasmSha256: sha256(wasm) }
  const result = await proof.browser((page) => page.evaluate(async ({ fixtures }) => {
    const { TexturePrefix } = await import('/src/kernel/gpu/texture-prefix.ts')
    const { prefixModule } = await import('/src/kernel/gpu/prefix-module.ts')
    const { exactFilterWgsl } = await import('/src/kernel/gpu/exact-filter.ts')
    const adapter = await navigator.gpu?.requestAdapter()
    if (!adapter) throw new Error('Real WebGPU required')
    const info = adapter.info
    const device = await adapter.requestDevice({
      requiredLimits: { maxTextureDimension2D: Math.max(...fixtures.flatMap((f) => [f.w, f.h])) },
    })
    const errors: string[] = []
    device.addEventListener('uncapturederror', (event) => errors.push(event.error.message))
    const arena = new Float32Array(256 * 64)
    const uniformBuffer = device.createBuffer({
      size: arena.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    let offset = 0
    let active: GPUCommandEncoder | undefined
    const uniform = (data: Float32Array) => {
      if (offset + 256 > arena.length) throw new Error('uniform arena exhausted')
      arena.set(data, offset)
      const binding = { buffer: uniformBuffer, offset: offset * 4, size: 1024 }
      offset += 256
      return binding
    }
    const flushUniforms = () => {
      device.queue.writeBuffer(uniformBuffer, 0, arena.subarray(0, offset))
    }
    const prefix = await TexturePrefix.create(device, uniform, prefixModule(true))
    const module = device.createShaderModule({ code: exactFilterWgsl(true) })
    const compilation = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error')
    if (compilation.length) throw new Error(compilation.map((m) => m.message).join('\n'))
    const refLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', minBindingSize: 1024 } },
        ...[1, 2, 3].map((binding) => ({ binding, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' as const } })),
      ],
    })
    const refPipelines = []
    for (let channel = 0; channel < 4; channel++) {
      refPipelines.push(await device.createRenderPipelineAsync({
        layout: device.createPipelineLayout({ bindGroupLayouts: [refLayout] }),
        vertex: { module, entryPoint: 'quad' },
        fragment: { module, entryPoint: 'fragment', constants: { FILTER_CHANNEL: channel }, targets: [{ format: 'rgba32float', writeMask: 1 << channel }] },
        primitive: { topology: 'triangle-list' },
      }))
    }
    const createTexture = (width: number, height: number) => device.createTexture({
      size: [width, height], format: 'rgba32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
    })
    const uploadKernel = (bytes: number[]) => {
      const texture = device.createTexture({
        size: [bytes.length / 4, 1], format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      })
      device.queue.writeTexture({ texture }, new Uint8Array(bytes), { bytesPerRow: bytes.length }, [bytes.length / 4, 1])
      return texture
    }
    const params = (f: typeof fixtures[number], marker: number) => {
      const u = new Float32Array(256)
      u.set([...f.origin, f.w, f.h], 0)
      u.set([...f.origin, f.w, f.h], 4)
      u.set([f.r, 0, 0, marker], 36)
      return u
    }
    const readTexture = async (texture: GPUTexture) => {
      const stride = Math.ceil((texture.width * 16) / 256) * 256
      const readback = device.createBuffer({ size: stride * texture.height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
      const encoder = device.createCommandEncoder()
      encoder.copyTextureToBuffer({ texture }, { buffer: readback, bytesPerRow: stride }, [texture.width, texture.height])
      device.queue.submit([encoder.finish()])
      await readback.mapAsync(GPUMapMode.READ)
      const padded = new Uint32Array(readback.getMappedRange())
      const out = new Uint32Array(texture.width * texture.height * 4)
      for (let y = 0; y < texture.height; y++)
        out.set(padded.subarray((y * stride) / 4, (y * stride) / 4 + texture.width * 4), y * texture.width * 4)
      readback.unmap()
      readback.destroy()
      return out
    }
    const encodeDirect = (target: GPUTexture, source: GPUTexture, kernel: GPUTexture, certified: GPUTexture, u: Float32Array, channels: number) => {
      const group = device.createBindGroup({
        layout: refLayout,
        entries: [
          { binding: 0, resource: uniform(u) },
          { binding: 1, resource: source.createView() },
          { binding: 2, resource: kernel.createView() },
          { binding: 3, resource: certified.createView() },
        ],
      })
      let drawn = false
      for (let channel = 0; channel < 4; channel++) {
        if (!(channels & (1 << channel))) continue
        const pass = active!.beginRenderPass({
          colorAttachments: [{ view: target.createView(), loadOp: drawn ? 'load' : 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
        })
        pass.setPipeline(refPipelines[channel])
        pass.setBindGroup(0, group)
        pass.draw(3)
        pass.end()
        drawn = true
      }
    }
    const submit = async () => {
      flushUniforms()
      const encoder = active!
      active = undefined
      const started = performance.now()
      device.queue.submit([encoder.finish()])
      await device.queue.onSubmittedWorkDone()
      offset = 0
      return performance.now() - started
    }
    const records = []
    let different = 0
    for (const f of fixtures) {
      const source = createTexture(f.w, f.h)
      const prefixTarget = createTexture(f.w, f.h)
      const directTarget = createTexture(f.w, f.h)
      device.queue.writeTexture({ texture: source }, new Uint32Array(f.values), { bytesPerRow: f.w * 16 }, [f.w, f.h])
      const kernel = uploadKernel(f.kernel)
      const certified = uploadKernel(f.certified)
      const rect = { x: f.origin[0], y: f.origin[1], w: f.w, h: f.h }
      active = device.createCommandEncoder()
      const rejected = prefix.encode(() => active!, prefixTarget, [source, kernel, certified], params(f, 2), f.r, 'box', rect, f.channels, 255)
      if (rejected) throw new Error(`policy 2 was admitted for ${f.name}`)
      if (!prefix.encode(() => active!, prefixTarget, [source, kernel, certified], params(f, 1), f.r, 'box', rect, f.channels, 255))
        throw new Error(`policy 1 prefix declined ${f.name}`)
      encodeDirect(directTarget, source, kernel, certified, params(f, 1), f.channels)
      await submit()
      const actual = await readTexture(prefixTarget)
      const expected = await readTexture(directTarget)
      let diffs = 0
      for (let i = 0; i < actual.length; i++) if (actual[i] !== expected[i]) diffs++
      different += diffs
      const timePath = async (marker: number, path: 'prefix' | 'direct') => {
        active = device.createCommandEncoder()
        if (path === 'prefix') {
          if (!prefix.encode(() => active!, prefixTarget, [source, kernel, certified], params(f, marker), f.r, 'box', rect, f.channels, 255))
            throw new Error(`timed prefix declined ${f.name}`)
        } else encodeDirect(directTarget, source, kernel, certified, params(f, 1), f.channels)
        return submit()
      }
      await timePath(1, 'prefix')
      await timePath(1, 'direct')
      const samples: { order: number; path: 'prefix' | 'direct'; ms: number }[] = []
      for (let order = 0; order < 3; order++) {
        const first = order % 2 === 0 ? 'direct' : 'prefix'
        const second = first === 'direct' ? 'prefix' : 'direct'
        for (const path of [first, second] as const) samples.push({ order, path, ms: await timePath(1, path) })
      }
      const median = (path: 'prefix' | 'direct') => {
        const values = samples.filter((sample) => sample.path === path).map((sample) => sample.ms).sort((a, b) => a - b)
        return values[Math.floor(values.length / 2)]
      }
      records.push({ name: f.name, radius: f.r, w: f.w, h: f.h, channels: f.channels, components: actual.length, diffs, samples, directMedianMs: median('direct'), prefixMedianMs: median('prefix') })
      for (const texture of [source, prefixTarget, directTarget, kernel, certified]) texture.destroy()
    }
    prefix.destroy()
    uniformBuffer.destroy()
    device.destroy()
    if (errors.length) throw new Error(errors.join('\n'))
    return {
      userAgent: navigator.userAgent,
      adapter: { vendor: info?.vendor, architecture: info?.architecture, device: info?.device, description: info?.description, isFallback: adapter.isFallbackAdapter },
      limits: { maxTextureDimension2D: adapter.limits.maxTextureDimension2D },
      different,
      records,
    }
  }, { fixtures }))
  await proof.write('gpu-result.json', result)
  if (result.different) throw new Error(`Policy-1 prefix differed in ${result.different} components`)
  return { wasmSha256: sha256(wasm), ...result }
})
