import {widePrefixBoundBits,type WidePrefixCertificate} from './prefix-wide-bound'
import { POLICY1_BOX_PREFIX_MIN_RADIUS, PREFIX_BYTES, RESULT_BYTES, METADATA_BYTES, READBACK_BYTES, prefixBandSize, prefixRgbBandSize } from './prefix-band'
import { filterSourceWindowUniforms, snapshotFilterSourceWindow, type FilterSourceWindow } from './filter-source-window'
import { prefixSamplingGeometry } from './prefix-sampling-geometry'
import { recordGpuDiagnostic, gpuDiagnosticsEnabled } from '../../../../design-desktop/src/render-terminal-diagnostics.mjs'
/// <reference types="@webgpu/types" />
/** Exact tent and box filtering, including fractional tent radii and cropped outputs,
 * with bounded GPU scratch. Uncertified rows retain the scalar exact path. */
export const PREFIX_SCRATCH_BYTES = 4 * 1024 * 1024
if (PREFIX_BYTES + RESULT_BYTES + METADATA_BYTES + READBACK_BYTES !== PREFIX_SCRATCH_BYTES)
  throw new Error('scratch accounting')
type Rectangle = { x: number; y: number; w: number; h: number }
export type PrefixPassTiming = (
  stage: 'prefix-scan' | 'prefix-solve' | 'prefix-resolve',
  width: number, height: number, radius: number, channel: number,
) => GPUComputePassTimestampWrites | undefined
export class TexturePrefix {
  private views?: WeakMap<GPUTexture, GPUTextureView>
  private prefix?: GPUBuffer
  private results?: GPUBuffer
  private metadata?: GPUBuffer
  private readback?: GPUBuffer
  private scratchLayout: GPUBindGroupLayout
  private sourceLayout: GPUBindGroupLayout
  private storageTargetLayout?: GPUBindGroupLayout
  private scratchGroup?: GPUBindGroup
  private scan!: GPUComputePipeline
  private solve!: GPUComputePipeline
  private solveRgb?: GPUComputePipeline
  private resolveRgb?: GPURenderPipeline
  private resolveAlpha?: GPUComputePipeline
  lastRenderPasses = 0
  lastComputePasses = 0
  private resolve: GPURenderPipeline[] = []
  get scratchBytes() {
    return this.prefix ? PREFIX_SCRATCH_BYTES : 0
  }
  private constructor(
    private device: GPUDevice,
    private uniform: (data: Float32Array) => GPUBufferBinding,
    private measure?: PrefixPassTiming,
    private readonly dynamicUniform = false,
  ) {
    this.sourceLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.COMPUTE | GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX,
          buffer: {
            type: 'uniform',
            minBindingSize: 1024,
            hasDynamicOffset: dynamicUniform,
          },
        },
        ...[1, 2, 3].map((binding) => ({
          binding,
          visibility: GPUShaderStage.COMPUTE | GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'unfilterable-float' as const },
        })),
      ],
    })
    this.scratchLayout = device.createBindGroupLayout({
      entries: [0, 1, 2].map((binding) => ({
        binding,
        visibility: GPUShaderStage.COMPUTE | GPUShaderStage.FRAGMENT,
        buffer: { type: 'storage' as const },
      })),
    })
  }
  /** Caller must admit every byte before allocation. */
  reserveScratch() {
    if (this.prefix) return
    try {
      const storage = (size: number) =>
        this.device.createBuffer({
          size,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
        })
      this.prefix = storage(PREFIX_BYTES)
      this.results = storage(RESULT_BYTES)
      this.metadata = storage(METADATA_BYTES)
      this.readback = this.device.createBuffer({
        size: READBACK_BYTES,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      })
      this.scratchGroup = this.device.createBindGroup({
        layout: this.scratchLayout,
        entries: [this.prefix, this.metadata, this.results].map((buffer, binding) => ({
          binding,
          resource: { buffer: buffer! },
        })),
      })
    } catch (error) {
      this.releaseScratch()
      throw error
    }
  }
  /** Call only after submitted GPU work and readback complete, or before first use. */
  releaseScratch() {
    this.prefix?.destroy()
    this.results?.destroy()
    this.metadata?.destroy()
    this.readback?.destroy()
    this.prefix = undefined
    this.results = undefined
    this.metadata = undefined
    this.readback = undefined
    this.scratchGroup = undefined
  }
  static async create(
    device: GPUDevice,
    uniform: (data: Float32Array) => GPUBufferBinding,
    source: string,
    reserve = true,
    measure?: PrefixPassTiming,
    dynamicUniform = false,
  ) {
    const candidate = new TexturePrefix(device, uniform, measure, dynamicUniform)
    try {
      await candidate.initialize(source)
      if (reserve) candidate.reserveScratch()
      return candidate
    } catch (error) {
      candidate.destroy()
      throw error
    }
  }
  private async initialize(code: string) {
    const computeAlphaEnabled =
      import.meta.env.VITE_DESIGN_PREFIX_COMPUTE_ALPHA === '1' && typeof GPUTextureUsage !== 'undefined'
    const alphaSuffix = `
@group(2) @binding(0) var prefixTargetOut:texture_storage_2d<rgba32float,write>;
@compute @workgroup_size(64) fn prefixResolveAlpha(@builtin(global_invocation_id) id:vec3<u32>){
 let outputLength=u32(u(50u).y);let count=u32(u(48u).z);
 if(id.x>=outputLength||id.y>=count){return;}
 let axis=u(48u).w;let line=u32(u(48u).y)+id.y;let x=id.x;
 let pixel=select(vec2<u32>(line,x),vec2<u32>(x,line),axis<0.5);
 let value=prefixResults[id.y*outputLength+x];
 var outAlpha:f32;
 if(prefixMetadata.lines[id.y].z!=0u&&value.y!=0u){outAlpha=bitcast<f32>(value.x);}
 else{
  let p=vec2<f32>(f32(pixel.x)+0.5,f32(pixel.y)+0.5)+u(0u).xy;
  let direction=select(vec2<f32>(0.0,1.0),vec2<f32>(1.0,0.0),axis<0.5);
  outAlpha=exactFilterChannel(p,direction,3u);
 }
 textureStore(prefixTargetOut,vec2<i32>(pixel),vec4<f32>(0.0,0.0,0.0,outAlpha));
}`
    let module: GPUShaderModule | undefined
    let storageTargetLayout: GPUBindGroupLayout | undefined
    let alphaLayout: GPUPipelineLayout | undefined
    if (computeAlphaEnabled) {
      try {
        const candidateModule = this.device.createShaderModule({ code: `${code}${alphaSuffix}` })
        const candidateErrors = (await candidateModule.getCompilationInfo()).messages.filter((m) => m.type === 'error')
        if (!candidateErrors.length) {
          storageTargetLayout = this.device.createBindGroupLayout({
            entries: [{
              binding: 0,
              visibility: GPUShaderStage.COMPUTE,
              storageTexture: { access: 'write-only', format: 'rgba32float', viewDimension: '2d' },
            }],
          })
          alphaLayout = this.device.createPipelineLayout({
            bindGroupLayouts: [this.sourceLayout, this.scratchLayout, storageTargetLayout],
          })
          module = candidateModule
        }
      } catch {
        // Fall back to the base module without write-only rgba32float storage.
      }
    }
    if (!module) {
      module = this.device.createShaderModule({ code })
      const errors = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error')
      if (errors.length) throw new Error(errors.map((m) => `${m.lineNum}:${m.message}`).join('\n'))
    }
    const layout = this.device.createPipelineLayout({
      bindGroupLayouts: [this.sourceLayout, this.scratchLayout],
    })
    const rgbEnabled = import.meta.env.VITE_DESIGN_PREFIX_RGB_RESOLVE !== '0'
    const compileAlpha = alphaLayout
      ? this.device
          .createComputePipelineAsync({
            layout: alphaLayout,
            compute: { module, entryPoint: 'prefixResolveAlpha' },
          })
          .catch(() => undefined)
      : Promise.resolve(undefined)
    const [resolveAlpha, scan, solve, ...rest] = await Promise.all([
      compileAlpha,
      this.device.createComputePipelineAsync({ layout, compute: { module, entryPoint: 'prefixScan' } }),
      this.device.createComputePipelineAsync({ layout, compute: { module, entryPoint: 'prefixSolve' } }),
      ...[0, 1, 2, 3].map((channel) =>
        this.device.createRenderPipelineAsync({
          layout,
          vertex: { module, entryPoint: 'quad' },
          fragment: {
            module,
            entryPoint: 'prefixResolve',
            constants: { PREFIX_CHANNEL: channel },
            targets: [{ format: 'rgba32float', writeMask: 1 << channel }],
          },
          primitive: { topology: 'triangle-list' },
        }),
      ),
      ...(rgbEnabled
        ? [
            this.device.createComputePipelineAsync({ layout, compute: { module, entryPoint: 'prefixSolveRgb' } }),
            this.device.createRenderPipelineAsync({
              layout,
              vertex: { module, entryPoint: 'quad' },
              fragment: { module, entryPoint: 'prefixResolveRgb', targets: [{ format: 'rgba32float' }] },
              primitive: { topology: 'triangle-list' },
            }),
          ]
        : []),
    ])
    this.scan = scan as GPUComputePipeline
    this.solve = solve as GPUComputePipeline
    this.resolve.push(...(rest.slice(0, 4) as GPURenderPipeline[]))
    if (rgbEnabled) {
      this.solveRgb = rest[4] as GPUComputePipeline
      this.resolveRgb = rest[5] as GPURenderPipeline
    }
    if (resolveAlpha && storageTargetLayout) {
      this.resolveAlpha = resolveAlpha as GPUComputePipeline
      this.storageTargetLayout = storageTargetLayout
    }
  }
  private viewFor(texture: GPUTexture): GPUTextureView {
    const views = (this.views ??= new WeakMap())
    let view = views.get(texture)
    if (!view) {
      view = texture.createView()
      views.set(texture, view)
    }
    return view
  }
  private sourceGroup(
    inputViews: GPUTextureView[],
    data: Float32Array,
    cache?: { buffer?: GPUBuffer; group?: GPUBindGroup },
  ) {
    const binding = this.uniform(data)
    const offsets = this.dynamicUniform ? [binding.offset ?? 0] : []
    let group: GPUBindGroup
    if (this.dynamicUniform && cache && cache.group && cache.buffer === binding.buffer) {
      group = cache.group
    } else {
      group = this.device.createBindGroup({
        layout: this.sourceLayout,
        entries: [
          {
            binding: 0,
            resource: this.dynamicUniform
              ? { buffer: binding.buffer, size: 1024 }
              : binding,
          },
          { binding: 1, resource: inputViews[0] },
          { binding: 2, resource: inputViews[1] },
          { binding: 3, resource: inputViews[2] },
        ],
      })
      if (this.dynamicUniform && cache) {
        cache.buffer = binding.buffer
        cache.group = group
      }
    }
    return { group, offsets }
  }
  resetCounters(encoder: GPUCommandEncoder) {
    if (this.metadata) encoder.clearBuffer(this.metadata, 0, 16)
  }
  encodeCountersReadback(encoder: GPUCommandEncoder) {
    if (!this.metadata || !this.readback) throw Error('Prefix scratch not reserved')
    encoder.copyBufferToBuffer(this.metadata, 0, this.readback, 0, 16)
  }
  async counters(encoder: GPUCommandEncoder) {
    this.encodeCountersReadback(encoder)
    this.device.queue.submit([encoder.finish()])
    return this.readCounters()
  }
  async readCounters() {
    if (!this.readback) throw Error('Prefix scratch not reserved')
    const started = gpuDiagnosticsEnabled() ? performance.now() : 0
    await this.readback.mapAsync(GPUMapMode.READ)
    try {
      recordGpuDiagnostic('prefix', { mapMs: performance.now() - started })
      const values = Array.from(new Uint32Array(this.readback.getMappedRange(), 0, 4))
      return { acceptedLines: values[0], declinedLines: values[1], acceptedPixels: values[2], narrowLines: values[3] }
    } finally {
      this.readback.unmap()
    }
  }
  canEncode(
    target: GPUTexture,
    inputs: GPUTexture[],
    base: Float32Array,
    originalRadius: number,
    kind: 'tent' | 'box',
    rect: Rectangle,
    channels = 15,
    maxBandLines = 255,
    sourceWindow?: FilterSourceWindow,
    shadowCertificate?: WidePrefixCertificate,
  ): boolean {
    const shadow = import.meta.env.VITE_DESIGN_BOUNDED_SHADOW_TENT !== '0' && widePrefixBoundBits(shadowCertificate,originalRadius)>0
    const box = kind === 'box'
    const extended = !box && import.meta.env.VITE_DESIGN_EXACT_CLAMP_PREFIX === '1'
    const geometry = prefixSamplingGeometry(base, originalRadius, extended, shadow?4096:2048, box)
    const window = sourceWindow === undefined ? undefined : snapshotFilterSourceWindow(inputs[0], base, sourceWindow)
    if (sourceWindow !== undefined && (import.meta.env.VITE_DESIGN_FILTER_SOURCE_WINDOW !== '1' || !window)) return false
    if (
      (kind !== 'tent' && !box) ||
      (box && (!Number.isInteger(originalRadius) || originalRadius > 1024 ||
        !(base[39] === 3 || (base[39] === 1 && base[38] === 0 && originalRadius >= POLICY1_BOX_PREFIX_MIN_RADIUS)) ||
        !!sourceWindow)) ||
      !Number.isFinite(originalRadius) ||
      originalRadius < 1 ||
      originalRadius > (import.meta.env.VITE_DESIGN_LARGE_SHADOW_TENT === '1' || shadow ? 4096 : 2048) ||
      base[36] !== Math.fround(originalRadius) ||
      (!Number.isInteger(originalRadius) && originalRadius < 3) ||
      !geometry ||
      base[242] !== 0 ||
      inputs.length < 3 ||
      !Number.isInteger(channels) ||
      channels < 1 ||
      channels > 15
    )
      return false
    if (
      ![rect.x, rect.y].every(v => Number.isFinite(v) && (extended || Number.isInteger(v))) ||
      ![rect.w, rect.h].every(Number.isInteger) ||
      Math.abs(rect.x) > 1048576 ||
      Math.abs(rect.y) > 1048576 ||
      rect.w < 1 ||
      rect.h < 1 ||
      rect.w > 16384 ||
      rect.h > 16384
    )
      return false
    if (
      base[0] !== rect.x ||
      base[1] !== rect.y ||
      base[2] !== rect.w ||
      base[3] !== rect.h ||
      !base.subarray(4, 6).every(v => Number.isFinite(v) && (extended || Number.isSafeInteger(v))) ||
      !base.subarray(6, 8).every(Number.isSafeInteger)
    )
      return false
    if (
      target.format !== 'rgba32float' ||
      inputs[0]?.format !== 'rgba32float' ||
      inputs[1]?.format !== 'rgba32float' ||
      inputs[2]?.format !== 'rgba32float' ||
      target.width !== rect.w ||
      target.height !== rect.h ||
      !window && (inputs[0].width !== base[6] || inputs[0].height !== base[7]) ||
      inputs[0].width > 16384 || inputs[0].height > 16384 ||
      inputs.includes(target)
    )
      return false
    const axis = base[37]
    if (axis !== 0 && axis !== 1) return false
    const length = geometry.length
    const outputLength = axis === 0 ? rect.w : rect.h
    const bandSize = prefixBandSize(length, maxBandLines, box ? outputLength : length)
    if (!Number.isInteger(bandSize) || bandSize < 1) return false
    return true
  }
  /** The caller passes original f64 radius and explicit kind before f32 upload. */
  encode(
    encoderSource: GPUCommandEncoder | (() => GPUCommandEncoder),
    target: GPUTexture,
    inputs: GPUTexture[],
    base: Float32Array,
    originalRadius: number,
    kind: 'tent' | 'box',
    rect: Rectangle,
    channels = 15,
    maxBandLines = 255,
    opaqueAlpha = false,
    rationalBoundBits = 0,
    sourceWindow?: FilterSourceWindow,
    certifiedTent = false,
    wideRational = false,
    shadowCertificate?: WidePrefixCertificate,
  ): boolean {
    const shadow = import.meta.env.VITE_DESIGN_BOUNDED_SHADOW_TENT !== '0' && widePrefixBoundBits(shadowCertificate,originalRadius)>0
    this.lastRenderPasses = 0
    this.lastComputePasses = 0
    const getEncoder = typeof encoderSource === 'function' ? encoderSource : () => encoderSource
    const window = sourceWindow === undefined ? undefined : snapshotFilterSourceWindow(inputs[0], base, sourceWindow)
    if (sourceWindow !== undefined && !window) return false
    if (
      !this.scratchGroup ||
      !this.canEncode(target, inputs, base, originalRadius, kind, rect, channels, maxBandLines, window, shadowCertificate)
    )
      return false
    base = filterSourceWindowUniforms(base, window)
    // The caller obtains this bound from the actual immutable coefficient
    // upload. Zero/unknown values retain the existing shader admission gate.
    wideRational=wideRational&&(import.meta.env.VITE_DESIGN_WIDE_RATIONAL_PREFIX==='1'||shadow)&&!certifiedTent
    const boundBits = Number.isInteger(rationalBoundBits) && rationalBoundBits >= 1 && rationalBoundBits <= (wideRational?184:120)
      ? rationalBoundBits : 0
    const box = kind === 'box'
    if (!box && import.meta.env.VITE_DESIGN_PREFIX_RGB_RESOLVE !== '0' && opaqueAlpha && channels === 7 && !shadow &&
        this.solveRgb && this.resolveRgb)
      return this.encodeOpaqueRgb(getEncoder, target, inputs, base, originalRadius, rect, maxBandLines, boundBits,certifiedTent,wideRational)
    const extended = !box && import.meta.env.VITE_DESIGN_EXACT_CLAMP_PREFIX === '1'
    const geometry = prefixSamplingGeometry(base, originalRadius, extended, shadow?4096:2048, box)!
    const axis = base[37],
      length = geometry.length,
      lineCount = axis === 0 ? rect.h : rect.w
    const outputLength = axis === 0 ? rect.w : rect.h
    const offset = geometry.offset
    const crossOffset = geometry.crossOffset
    const rational = !Number.isInteger(originalRadius) || originalRadius > 512
    // A regional box can write past its source on the filtered axis. The
    // result plane is indexed by the output length in both solve and resolve.
    const bandSize = prefixBandSize(length, maxBandLines, box ? outputLength : length)
    const targetView = this.viewFor(target)
    const inputViews = [0, 1, 2].map((i) => this.viewFor(inputs[i] || inputs[0]))
    const useComputeAlpha = channels === 8 && !!this.resolveAlpha && !!this.storageTargetLayout &&
      typeof GPUTextureUsage !== 'undefined' && ((target.usage ?? 0) & GPUTextureUsage.STORAGE_BINDING) !== 0
    const storageTargetGroup = useComputeAlpha ? this.device.createBindGroup({
      layout: this.storageTargetLayout!,
      entries: [{ binding: 0, resource: targetView }],
    }) : undefined
    const u = new Float32Array(base.length)
    const bindCache: { buffer?: GPUBuffer; group?: GPUBindGroup } = {}
    let drawn = false
    for (let channel = 0; channel < 4; channel++) {
      if (!(channels & (1 << channel))) continue
      for (let first = 0; first < lineCount; first += bandSize) {
        const count = Math.min(bandSize, lineCount - first)
        u.set(base)
        u.set([length, first, count, axis], 192)
        u.set([channel, box ? originalRadius : rational||certifiedTent||wideRational ? Math.floor(originalRadius) - 1 : originalRadius,
          box ? 4 : wideRational?3:certifiedTent?2:rational ? 1 : 0, boundBits], 196)
        u.set([offset, outputLength, crossOffset, geometry.padding], 200)
        const { group, offsets: groupOffsets } = this.sourceGroup(inputViews, u, bindCache)
        // uniform() may submit and replace the caller's bounded command encoder.
        const encoder = getEncoder()
        const scan = encoder.beginComputePass({
          timestampWrites: this.measure?.('prefix-scan', length, count, originalRadius, channel),
        })
        scan.setPipeline(this.scan)
        scan.setBindGroup(0, group, groupOffsets)
        scan.setBindGroup(1, this.scratchGroup)
        scan.dispatchWorkgroups(count)
        scan.end()
        const solve = encoder.beginComputePass({
          timestampWrites: this.measure?.('prefix-solve', outputLength, count, originalRadius, channel),
        })
        solve.setPipeline(this.solve)
        solve.setBindGroup(0, group, groupOffsets)
        solve.setBindGroup(1, this.scratchGroup)
        solve.dispatchWorkgroups(Math.ceil(outputLength / 64), count)
        solve.end()
        if (useComputeAlpha && storageTargetGroup) {
          const resolve = encoder.beginComputePass({
            timestampWrites: this.measure?.('prefix-resolve', outputLength, count, originalRadius, channel),
          })
          resolve.setPipeline(this.resolveAlpha!)
          resolve.setBindGroup(0, group, groupOffsets)
          resolve.setBindGroup(1, this.scratchGroup)
          resolve.setBindGroup(2, storageTargetGroup)
          resolve.dispatchWorkgroups(Math.ceil(outputLength / 64), count)
          resolve.end()
          drawn = true
          this.lastComputePasses += 3
        } else {
          const resolve = encoder.beginRenderPass({
            timestampWrites: this.measure?.('prefix-resolve', outputLength, count, originalRadius, channel),
            colorAttachments: [
              {
                view: targetView,
                loadOp: drawn ? 'load' : 'clear',
                storeOp: 'store',
                clearValue: [0, 0, 0, opaqueAlpha ? 1 : 0],
              },
            ],
          })
          resolve.setPipeline(this.resolve[channel])
          resolve.setBindGroup(0, group, groupOffsets)
          resolve.setBindGroup(1, this.scratchGroup)
          if (axis === 0) resolve.setScissorRect(0, first, rect.w, count)
          else resolve.setScissorRect(first, 0, count, rect.h)
          resolve.draw(3)
          resolve.end()
          drawn = true
          this.lastRenderPasses++
          this.lastComputePasses += 2
        }
      }
    }
    return true
  }
  /** Opaque-alpha specialization only. Each band completes all three channel
   * scans/solves before one full-RGB resolve. Uniform allocation may roll the
   * encoder between channels; always reacquire it after creating the group. */
  private encodeOpaqueRgb(getEncoder: () => GPUCommandEncoder, target: GPUTexture, inputs: GPUTexture[],
    base: Float32Array, radius: number, rect: Rectangle, maxBandLines: number, rationalBoundBits: number,certifiedTent=false,wideRational=false): boolean {
    const geometry = prefixSamplingGeometry(base, radius, import.meta.env.VITE_DESIGN_EXACT_CLAMP_PREFIX === '1')!
    const axis = base[37], length = geometry.length
    const outputLength = axis === 0 ? rect.w : rect.h, lineCount = axis === 0 ? rect.h : rect.w
    const bandSize = prefixRgbBandSize(length, outputLength, maxBandLines)
    if (!bandSize) return false
    const offset = geometry.offset
    const crossOffset = geometry.crossOffset
    const rational = !Number.isInteger(radius) || radius > 512
    const targetView = this.viewFor(target)
    const inputViews = [0, 1, 2].map(i => this.viewFor(inputs[i] || inputs[0]))
    const u = new Float32Array(base.length)
    const bindCache: { buffer?: GPUBuffer; group?: GPUBindGroup } = {}
    let drawn = false
    for (let first = 0; first < lineCount; first += bandSize) {
      const count = Math.min(bandSize, lineCount - first)
      let lastGroup!: GPUBindGroup
      let lastGroupOffsets: number[] = []
      for (let channel = 0; channel < 3; channel++) {
        u.set(base)
        u.set([length, first, count, axis], 192)
        u.set([channel, rational||certifiedTent||wideRational ? Math.floor(radius) - 1 : radius, wideRational?3:certifiedTent?2:rational ? 1 : 0, rationalBoundBits], 196)
        u.set([offset, outputLength, crossOffset, geometry.padding], 200)
        const bound = this.sourceGroup(inputViews, u, bindCache)
        lastGroup = bound.group
        lastGroupOffsets = bound.offsets
        const encoder = getEncoder()
        const scan = encoder.beginComputePass({ timestampWrites: this.measure?.('prefix-scan', length, count, radius, channel) })
        scan.setPipeline(this.scan); scan.setBindGroup(0, lastGroup, lastGroupOffsets); scan.setBindGroup(1, this.scratchGroup!)
        scan.dispatchWorkgroups(count); scan.end()
        const solve = encoder.beginComputePass({ timestampWrites: this.measure?.('prefix-solve', outputLength, count, radius, channel) })
        solve.setPipeline(this.solveRgb!); solve.setBindGroup(0, lastGroup, lastGroupOffsets); solve.setBindGroup(1, this.scratchGroup!)
        solve.dispatchWorkgroups(Math.ceil(outputLength / 64), count); solve.end()
        this.lastComputePasses += 2
      }
      const resolve = getEncoder().beginRenderPass({
        timestampWrites: this.measure?.('prefix-resolve', outputLength, count, radius, -1),
        colorAttachments: [{ view: targetView, loadOp: drawn ? 'load' : 'clear',
          storeOp: 'store', clearValue: [0, 0, 0, 1] }],
      })
      resolve.setPipeline(this.resolveRgb!); resolve.setBindGroup(0, lastGroup, lastGroupOffsets); resolve.setBindGroup(1, this.scratchGroup!)
      if (axis === 0) resolve.setScissorRect(0, first, rect.w, count)
      else resolve.setScissorRect(first, 0, count, rect.h)
      resolve.draw(3); resolve.end(); drawn = true; this.lastRenderPasses++
    }
    return true
  }
  destroy() {
    this.releaseScratch()
  }
}
