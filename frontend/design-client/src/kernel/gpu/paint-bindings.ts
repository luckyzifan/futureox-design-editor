import type { Texture } from './types'
import { hostedStraightFloatInputs } from './source-bitmap-grid'
import { SCALAR_COVERAGE_UNIFORM } from './scalar-coverage'
import type { GpuBindingCache } from './binding-cache'

const EMPTY_OFFSETS: number[] = []
const EMPTY_RESOURCES: readonly object[] = Object.freeze([])

export class PaintBindings {
  private readonly bindKey7: object[] = new Array(7)
  private readonly bindKey8: object[] = new Array(8)
  bind(u: Float32Array, inputs: Texture[], managed: boolean, softwareRaster: boolean,
    straightSources: WeakSet<Texture>, blank: Texture, byteBlank: Texture | undefined,
    upload: (u: Float32Array) => GPUBufferBinding & { offset: number },
    note: (texture?: GPUTexture) => void, cache: GpuBindingCache, device: GPUDevice,
    layout: GPUBindGroupLayout, curves: GPUBuffer | undefined, dynamic: boolean, bundles: boolean) {
    const straight = managed && inputs[1] && straightSources.has(inputs[1]) ? inputs[1] : undefined
    if (managed) {
      for (let i = 0; i < inputs.length; i++) {
        const input = inputs[i]
        if (i !== 1 && input && straightSources.has(input))
          throw Error('Straight RGBA byte image must be the hosted paint source')
      }
    }
    if (straight && u[207] !== 1) throw Error('Straight RGBA byte image requires hosted byte sampling')
    let i0: Texture | undefined, i1: Texture | undefined, i2: Texture | undefined, i3: Texture | undefined
    let byteImage: Texture | undefined
    if (straight) {
      const routed = hostedStraightFloatInputs(inputs, straight, blank)
      i0 = routed.inputs[0]; i1 = routed.inputs[1]; i2 = routed.inputs[2]; i3 = routed.inputs[3]
      byteImage = routed.byteImage
      if (!byteImage) throw Error('Hosted byte image sampler is unavailable')
    } else {
      i0 = inputs[0]; i1 = inputs[1]; i2 = inputs[2]; i3 = inputs[3]
      byteImage = byteBlank
    }
    let flags = 0
    if (i0) flags |= (i0.scalarCoverage ? 1 : 0) | (i0.transparentZero ? 16 : 0) | (i0.uniformColor ? 256 : 0)
    if (i1) flags |= (i1.scalarCoverage ? 2 : 0) | (i1.transparentZero ? 32 : 0) | (i1.uniformColor ? 512 : 0)
    if (i2) flags |= (i2.scalarCoverage ? 4 : 0) | (i2.transparentZero ? 64 : 0) | (i2.uniformColor ? 1024 : 0)
    if (i3) flags |= (i3.scalarCoverage ? 8 : 0) | (i3.transparentZero ? 128 : 0) | (i3.uniformColor ? 2048 : 0)
    u[SCALAR_COVERAGE_UNIFORM] = flags
    u[240] = managed ? 1 : 0
    u[253] = softwareRaster ? 1 : 0
    u[254] = 9
    u[255] = 19 // Exact sampler limb count; keep compiler loops bounded.
    if (!curves) throw Error("Paint requires a curve buffer")
    const uniform = upload(u)
    const blankRes = blank.resource as GPUTexture
    const t0 = i0 ? (i0.resource as GPUTexture) : blankRes
    const t1 = i1 ? (i1.resource as GPUTexture) : blankRes
    const t2 = i2 ? (i2.resource as GPUTexture) : blankRes
    const t3 = i3 ? (i3.resource as GPUTexture) : blankRes
    const byteResource = byteImage ? (byteImage.resource as GPUTexture) : undefined
    note(t0)
    note(t1)
    note(t2)
    note(t3)
    note(byteResource)
    const offset = dynamic ? 0 : uniform.offset
    const create = () => {
      const entries: GPUBindGroupEntry[] = [
        { binding: 0, resource: { ...uniform, offset } },
        { binding: 1, resource: cache.view(t0) },
        { binding: 2, resource: cache.view(t1) },
        { binding: 3, resource: cache.view(t2) },
        { binding: 5, resource: cache.view(t3) },
        { binding: 4, resource: { buffer: curves } },
      ]
      if (byteResource) entries.push({ binding: 6, resource: cache.view(byteResource) })
      return device.createBindGroup({ layout: layout, entries })
    }
    let group: GPUBindGroup
    if (import.meta.env.VITE_DESIGN_BINDING_CACHE === '0') {
      cache.groupCreates++
      group = create()
    } else {
      const key = byteResource ? this.bindKey8 : this.bindKey7
      key[0] = layout
      key[1] = uniform.buffer
      key[2] = curves
      key[3] = t0
      key[4] = t1
      key[5] = t2
      key[6] = t3
      if (byteResource) key[7] = byteResource
      group = cache.group(key, offset, create)
    }
    const resources = bundles
      ? (byteResource ? [t0, t1, t2, t3, byteResource] : [t0, t1, t2, t3])
      : EMPTY_RESOURCES
    return { group, offsets: dynamic ? [uniform.offset] : EMPTY_OFFSETS, resources }
  }
}
