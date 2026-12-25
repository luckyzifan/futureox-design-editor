/// <reference types="@webgpu/types" />

export type ManagedLayerFormat = 'rgba32float' | 'rgba16float' | 'rgba8unorm'

export function formatBytesPerPixel(format: GPUTextureFormat): number {
  if (format === 'rgba32float') return 16
  if (format === 'rgba16float') return 8
  return 4
}

export function selectManagedLayerFormat(
  managed: boolean,
  hdr: boolean,
  displayMath: boolean,
  halfFloatEnabled = false,
): ManagedLayerFormat {
  if (!managed) return 'rgba8unorm'
  // Exact export / desktopFullMath (!displayMath) and HDR surfaces always keep
  // full 32-bit IEEE-754 float intermediates. Interactive display-math scenes
  // halve intermediate layer bandwidth and memory (8 B/px vs 16 B/px) via fp16.
  if (displayMath && !hdr && halfFloatEnabled) return 'rgba16float'
  return 'rgba32float'
}

const F32_SCRATCH = new ArrayBuffer(4)
const F32_VIEW = new Float32Array(F32_SCRATCH)
const U32_VIEW = new Uint32Array(F32_SCRATCH)

let float16Lut: Float32Array | null = null

function computeFloat16BitsToFloat32(bits: number): number {
  const sign = (bits & 0x8000) << 16
  const exp = (bits >>> 10) & 0x1f
  const mant = bits & 0x03ff
  if (exp === 0) {
    if (mant === 0) {
      U32_VIEW[0] = sign
      return F32_VIEW[0]
    }
    let m = mant
    let e = -14
    while ((m & 0x0400) === 0) {
      m <<= 1
      e -= 1
    }
    m &= 0x03ff
    U32_VIEW[0] = sign | ((e + 127) << 23) | (m << 13)
    return F32_VIEW[0]
  }
  if (exp === 0x1f) {
    U32_VIEW[0] = sign | 0x7f800000 | (mant << 13)
    return F32_VIEW[0]
  }
  U32_VIEW[0] = sign | ((exp - 15 + 127) << 23) | (mant << 13)
  return F32_VIEW[0]
}

/**
 * Lazily builds the complete 65,536-entry IEEE-754 binary16 -> binary32 lookup
 * table (256 KiB). Every entry is bit-exact (0 ULP), including signed zeros,
 * all 2,046 subnormals, infinities, and NaN payloads.
 */
function getFloat16Lut(): Float32Array {
  if (float16Lut !== null) return float16Lut
  const lut = new Float32Array(65536)
  for (let i = 0; i < 65536; i++) {
    lut[i] = computeFloat16BitsToFloat32(i)
  }
  float16Lut = lut
  return lut
}

export function float16BitsToFloat32(bits: number): number {
  return getFloat16Lut()[bits & 0xffff]
}

export function decodeFloat16ToFloat32(words: Uint16Array): Float32Array {
  const lut = getFloat16Lut()
  const len = words.length
  const out = new Float32Array(len)
  for (let i = 0; i < len; i++) {
    out[i] = lut[words[i]]
  }
  return out
}

const DEFAULT_MAX_BUNDLES = 256

type BundleEntry = {
  bundle: GPURenderBundle
  resources: readonly object[]
}

export class RenderBundleCache {
  private objectIds = new WeakMap<object, number>()
  private nextObjectId = 1
  private entries = new Map<string, BundleEntry>()
  private byTexture = new Map<object, Set<string>>()
  records = 0
  hits = 0
  evictions = 0

  constructor(private readonly maxEntries = DEFAULT_MAX_BUNDLES) {}

  get size(): number {
    return this.entries.size
  }

  private idOf(obj: object): number {
    let id = this.objectIds.get(obj)
    if (id === undefined) {
      id = this.nextObjectId++
      this.objectIds.set(obj, id)
    }
    return id
  }

  executeFullscreenQuad(
    pass: GPURenderPassEncoder,
    device: GPUDevice,
    colorFormat: GPUTextureFormat,
    pipelines: readonly GPURenderPipeline[],
    group: GPUBindGroup,
    offsets: readonly number[],
    resources: readonly object[],
    enabled = true,
  ): void {
    if (
      !enabled ||
      typeof device?.createRenderBundleEncoder !== 'function' ||
      typeof pass?.executeBundles !== 'function'
    ) {
      for (const pipeline of pipelines) {
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group, offsets)
        pass.draw(3)
      }
      return
    }

    const pipeKey =
      pipelines.length === 1
        ? String(this.idOf(pipelines[0]))
        : pipelines.map((p) => this.idOf(p)).join(',')
    const offsetKey =
      offsets.length === 0
        ? '-1'
        : offsets.length === 1
          ? String(offsets[0])
          : offsets.join(',')
    const key = `${colorFormat}|${pipeKey}|${this.idOf(group)}|${offsetKey}`

    const existing = this.entries.get(key)
    if (existing) {
      // Refresh LRU insertion order
      this.entries.delete(key)
      this.entries.set(key, existing)
      this.hits++
      pass.executeBundles([existing.bundle])
      return
    }

    const bundleEncoder = device.createRenderBundleEncoder({
      colorFormats: [colorFormat],
    })
    for (const pipeline of pipelines) {
      bundleEncoder.setPipeline(pipeline)
      bundleEncoder.setBindGroup(0, group, offsets)
      bundleEncoder.draw(3)
    }
    const bundle = bundleEncoder.finish()

    if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey !== undefined) {
        this.removeKey(oldestKey)
        this.evictions++
      }
    }

    this.entries.set(key, { bundle, resources })
    for (const res of resources) {
      if (!res || typeof res !== 'object') continue
      let set = this.byTexture.get(res)
      if (!set) {
        set = new Set()
        this.byTexture.set(res, set)
      }
      set.add(key)
    }
    this.records++
    pass.executeBundles([bundle])
  }

  invalidateTexture(resource: object | undefined): void {
    if (!resource) return
    const keys = this.byTexture.get(resource)
    if (!keys) return
    this.byTexture.delete(resource)
    for (const key of [...keys]) {
      this.removeKey(key)
    }
  }

  private removeKey(key: string): void {
    const entry = this.entries.get(key)
    if (!entry) return
    this.entries.delete(key)
    for (const res of entry.resources) {
      const set = this.byTexture.get(res)
      if (!set) continue
      set.delete(key)
      if (set.size === 0) this.byTexture.delete(res)
    }
  }

  clear(): void {
    this.entries.clear()
    this.byTexture.clear()
  }
}
