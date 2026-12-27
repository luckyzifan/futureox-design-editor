// Hardware-only acceptance for the production WGSL. Compare every channel
// against independent CPU sums, including incomplete workgroups and pitch.
import { readFile } from 'node:fs/promises'

export async function checkByteBox(page, probe) {
  const shader = new URL('../../../design-client/src/kernel/gpu/byte-box-scan.wgsl', import.meta.url)
  return page.evaluate(async ({ code, probe }) => {
    const adapter = await navigator.gpu?.requestAdapter(probe && { powerPreference: probe.powerPreference })
    if (adapter?.info.isFallbackAdapter !== false) throw Error('Hardware WebGPU required')
    if (probe && (adapter.info.vendor !== probe.vendor || adapter.info.architecture !== probe.architecture))
      throw Error('Unexpected byte box GPU')
    const device = await adapter.requestDevice()
    let cases = 0, channels = 0
    try {
      const module = device.createShaderModule({ code })
      const pipelines = new Map()
      for (const [width, height, radius] of [[65, 37, 56], [257, 129, 57], [67, 255, 128], [1, 1029, 512], [1031, 3, 512]]) {
        const entryPoint = radius <= 56 ? 'boxScanTiledBlocks' : 'boxScan'
        if (!pipelines.has(entryPoint)) {
          pipelines.set(entryPoint, await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } }))
        }
        const pipeline = pipelines.get(entryPoint)
        const size = { width, height }
        const format = 'rgba8unorm'
        const source = device.createTexture({ size, format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })
        const output = device.createTexture({ size, format, usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC })
        const pitch = Math.ceil(width / 64) * 256
        const result = device.createBuffer({ size: pitch * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
        const params = new Float32Array(256)
        const uniforms = device.createBuffer({ size: params.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
        const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: uniforms } },
          { binding: 1, resource: source.createView() },
          { binding: 2, resource: output.createView() },
        ] })
        const bytes = new Uint8Array(width * height * 4)
        for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 73) ^ (i >>> 3) ^ (i >>> 11)
        device.queue.writeTexture({ texture: source }, bytes, { bytesPerRow: width * 4 }, size)
        for (const vertical of [0, 1]) for (const extend of [0, 1]) {
          const length = vertical ? height : width
          const lines = vertical ? width : height
          params.set([radius, vertical, extend, 2], 36)
          device.queue.writeBuffer(uniforms, 0, params)
          const encoder = device.createCommandEncoder()
          const pass = encoder.beginComputePass()
          pass.setPipeline(pipeline)
          pass.setBindGroup(0, group)
          if (radius <= 56) pass.dispatchWorkgroups(Math.ceil(width / 16), Math.ceil(height / 16))
          else pass.dispatchWorkgroups(Math.ceil(lines / 32), Math.ceil(length / 32))
          pass.end()
          encoder.copyTextureToBuffer({ texture: output }, { buffer: result, bytesPerRow: pitch }, size)
          device.queue.submit([encoder.finish()])
          await result.mapAsync(GPUMapMode.READ)
          const actual = new Uint8Array(result.getMappedRange())
          const span = 2 * radius + 1
          const sums = new Uint32Array(length + span)
          for (let line = 0; line < lines; line++) for (let c = 0; c < 4; c++) {
            for (let i = 0; i < length + 2 * radius; i++) {
              const pos = i - radius
              const p = Math.max(0, Math.min(length - 1, pos))
              const index = vertical ? p * width + line : line * width + p
              sums[i + 1] = sums[i] + (extend || (pos >= 0 && pos < length) ? bytes[index * 4 + c] : 0)
            }
            for (let pos = 0; pos < length; pos++) {
              const expected = Math.floor((sums[pos + span] - sums[pos] + radius) / span)
              const at = vertical ? pos * pitch + line * 4 : line * pitch + pos * 4
              if (actual[at + c] !== expected) throw Error(`Byte box mismatch r=${radius} vertical=${vertical} extend=${extend} line=${line} pos=${pos} channel=${c}`)
              channels++
            }
          }
          result.unmap()
          cases++
        }
        for (const resource of [source, output, result, uniforms]) resource.destroy()
      }
      return { cases, channels }
    } finally {
      device.destroy()
    }
  }, { code: await readFile(shader, 'utf8'), probe })
}
