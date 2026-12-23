/// <reference types="@webgpu/types" />
import type { ImageAdjust } from '../../model'
import { canScanByteBox, createByteBoxScan, selectByteBoxVariant } from './byte-box-scan'
import { hardwareLinearDisplayFilterWgsl, writeHardwareLinearDisplayTaps } from './display-filter'
import type { FilterSourceWindow } from './filter-source-window'
import { gaussianReductionHardwareLinearWgsl } from './gaussian-reduction'
import { imageAdjustActive } from './image-adjust'
import { reportOptionalRenderFallback } from './fallback-diagnostics'
import { createImageAdjustPipeline, IMAGE_ADJUST_UNIFORM_BYTES, packImageAdjustUniforms, type ImageAdjustGpuPipeline } from './image-adjust-shader'
import type { RenderBundleCache } from './render-bundle-cache'
import type { GpuScene, Rect, Texture } from './types'

export type ByteBoxScanPipelines = Awaited<ReturnType<typeof createByteBoxScan>>

export interface InteractiveBindingCache {
  groupCreates: number
  view(tex: GPUTexture): GPUTextureView
  group(key: readonly unknown[], offset: number, create: () => GPUBindGroup): GPUBindGroup
}

export interface InteractiveUniformSlice {
  buffer: GPUBuffer
  offset: number
  size: number
}

type EncoderSource = GPUCommandEncoder | (() => GPUCommandEncoder)
const resolveEncoder = (encoder: EncoderSource) => typeof encoder === 'function' ? encoder() : encoder

export function sceneHasAdjustedImage(scene: GpuScene): boolean {
  return Object.values(scene.nodes).some((node) =>
    node.fills?.some((fill) => fill.visible && !!fill.image && imageAdjustActive(fill.adjust)) ||
    node.strokes?.some((stroke) => stroke.paint.visible && !!stroke.paint.image && imageAdjustActive(stroke.paint.adjust)),
  )
}

export function dispatchByteBoxScan(
  encoder: GPUCommandEncoder,
  device: GPUDevice,
  bindingCache: InteractiveBindingCache,
  byteBoxScan: ByteBoxScanPipelines,
  uniform: InteractiveUniformSlice,
  sourceTex: GPUTexture,
  targetTex: GPUTexture,
  u: Float32Array,
  target: Texture,
) {
  const variant = selectByteBoxVariant(u[36])
  const selected = variant === 'tiled'
    ? byteBoxScan.tiled
    : variant === 'tiledBlocks'
    ? byteBoxScan.tiledBlocks
    : byteBoxScan
  const { pipeline, layout } = selected
  const create = () => device.createBindGroup({
    layout,
    entries: [
      { binding: 0, resource: uniform },
      { binding: 1, resource: bindingCache.view(sourceTex) },
      { binding: 2, resource: bindingCache.view(targetTex) },
    ],
  })
  const group = import.meta.env.VITE_DESIGN_BINDING_CACHE === '0'
    ? (bindingCache.groupCreates++, create())
    : bindingCache.group([layout, uniform.buffer, sourceTex, targetTex], uniform.offset, create)
  const pass = encoder.beginComputePass()
  pass.setPipeline(pipeline)
  pass.setBindGroup(0, group)
  if (variant !== 'scan') {
    pass.dispatchWorkgroups(Math.ceil(target.width / 16), Math.ceil(target.height / 16))
  } else {
    const horizontal = u[37] === 0
    pass.dispatchWorkgroups(
      Math.ceil((horizontal ? target.height : target.width) / 32),
      Math.ceil((horizontal ? target.width : target.height) / 32),
    )
  }
  pass.end()
}

export class WebGpuInteractiveShaders {
  private hardwareLinearLayout?: GPUBindGroupLayout
  private hardwareLinearSampler?: GPUSampler
  private hardwareLinearDisplayFilter?: GPURenderPipeline
  private hardwareLinearDisplayFilterFailed = false
  readonly hardwareLinearResampleModes = new Set<number>()
  byteBoxScan?: ByteBoxScanPipelines
  byteBoxRequested = false
  byteBoxFailed = false
  imageAdjustRequested = false
  private imageAdjustPipeline?: ImageAdjustGpuPipeline
  private imageAdjustFailed = false
  private imageAdjustUniform?: GPUBuffer

  hardwareLinearDisplaySupported(device: GPUDevice, hdr: boolean, disposed: boolean, lost: boolean, layerFormat: GPUTextureFormat): boolean {
    return import.meta.env.VITE_DESIGN_HARDWARE_LINEAR_DISPLAY === '1' &&
      !hdr && !disposed && !lost &&
      (layerFormat === 'rgba8unorm' || device.features.has('float32-filterable'))
  }

  ensureHardwareLinearBinding(device: GPUDevice, dynamicUniformBindings: boolean): { layout: GPUBindGroupLayout; sampler: GPUSampler } {
    this.hardwareLinearLayout ??= device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX,
          buffer: { type: 'uniform', minBindingSize: 1024, hasDynamicOffset: dynamicUniformBindings },
        },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    })
    this.hardwareLinearSampler ??= device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    })
    return { layout: this.hardwareLinearLayout, sampler: this.hardwareLinearSampler }
  }

  private bindHardwareLinear(
    device: GPUDevice,
    dynamicUniformBindings: boolean,
    bindingCache: InteractiveBindingCache,
    uniform: InteractiveUniformSlice,
    source: Texture,
    noteUnsubmittedTexture: (tex: GPUTexture) => void,
  ) {
    const { layout, sampler } = this.ensureHardwareLinearBinding(device, dynamicUniformBindings)
    const tex = source.resource as GPUTexture
    noteUnsubmittedTexture(tex)
    const offset = dynamicUniformBindings ? 0 : uniform.offset
    const create = () => device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { ...uniform, offset } },
        { binding: 1, resource: bindingCache.view(tex) },
        { binding: 2, resource: sampler },
      ],
    })
    const group = import.meta.env.VITE_DESIGN_BINDING_CACHE === '0'
      ? (bindingCache.groupCreates++, create())
      : bindingCache.group([layout, uniform.buffer, tex], offset, create)
    return { group, offsets: dynamicUniformBindings ? [uniform.offset] : [], resources: [tex] }
  }

  resampleShaderSource(useHardwareLinear: boolean, fallbackWgsl: string): { code: string; label: string } {
    return useHardwareLinear
      ? { code: gaussianReductionHardwareLinearWgsl, label: 'Hardware-linear reduced Gaussian display reconstruction' }
      : { code: fallbackWgsl, label: 'Reduced Gaussian display reconstruction' }
  }

  async prepareHardwareLinearDisplayFilter(
    device: GPUDevice,
    layerFormat: GPUTextureFormat,
    dynamicUniformBindings: boolean,
    validated: <T>(create: () => T | Promise<T>) => Promise<T>,
    assertOwner: (device: GPUDevice) => void,
  ) {
    if (this.hardwareLinearDisplayFilter || this.hardwareLinearDisplayFilterFailed) return
    try {
      const { layout: linearLayout } = this.ensureHardwareLinearBinding(device, dynamicUniformBindings)
      const module = await validated(() => device.createShaderModule({
        code: hardwareLinearDisplayFilterWgsl,
        label: 'Hardware-linear integrated display filter',
      }))
      const pipeline = await validated(() => device.createRenderPipelineAsync({
        layout: device.createPipelineLayout({ bindGroupLayouts: [linearLayout] }),
        vertex: { module, entryPoint: 'quad' },
        fragment: { module, entryPoint: 'fragment', targets: [{ format: layerFormat }] },
        primitive: { topology: 'triangle-list' },
      }))
      assertOwner(device)
      this.hardwareLinearDisplayFilter = pipeline
    } catch (error) {
      this.hardwareLinearDisplayFilterFailed = true
      reportOptionalRenderFallback('Hardware-linear display filter unavailable; using paired display filter', error)
    }
  }

  tryDispatchHardwareLinear(args: {
    encoder: EncoderSource
    device: GPUDevice
    layerFormat: GPUTextureFormat
    dynamicUniformBindings: boolean
    hdr: boolean
    disposed: boolean
    lost: boolean
    bindingCache: InteractiveBindingCache
    renderBundles: RenderBundleCache
    renderBundlesEnabled: boolean
    modePipelines: Map<number, GPURenderPipeline>
    uniform: (u: Float32Array) => InteractiveUniformSlice
    noteUnsubmittedTexture: (tex: GPUTexture) => void
    noteDraw: (mode: number, draws: number, pixels: number) => void
    u: Float32Array
    pairSource: Texture | undefined
    target: Texture
    channels: number
    region: Rect | undefined
    sourceWindow: FilterSourceWindow | undefined
    displayFilter: boolean
    filter: { kind: 'tent'; radius: number } | undefined
  }): 'resample' | 'filter' | undefined {
    const {
      device, layerFormat, dynamicUniformBindings, hdr, disposed, lost,
      bindingCache, renderBundles, renderBundlesEnabled, modePipelines, uniform,
      noteUnsubmittedTexture, noteDraw, u, pairSource, target, channels, region,
      sourceWindow, displayFilter, filter,
    } = args
    if (channels !== 15 || region || !pairSource || pairSource.scalarCoverage || pairSource.binaryCoverage) return undefined
    const targetTex = target.resource as GPUTexture
    const targetFormat = targetTex.format || layerFormat
    if ((u[16] === 74 || u[16] === 75) && this.hardwareLinearResampleModes.has(u[16])) {
      const pipeline = modePipelines.get(u[16])
      if (!pipeline) return undefined
      const slice = uniform(u)
      const bind = this.bindHardwareLinear(device, dynamicUniformBindings, bindingCache, slice, pairSource, noteUnsubmittedTexture)
      const pass = resolveEncoder(args.encoder).beginRenderPass({
        colorAttachments: [{ view: bindingCache.view(targetTex), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
      })
      renderBundles.executeFullscreenQuad(pass, device, targetFormat, [pipeline], bind.group, bind.offsets, bind.resources, renderBundlesEnabled)
      pass.end()
      noteDraw(u[16], 1, target.width * target.height)
      return 'resample'
    }
    if (displayFilter && this.hardwareLinearDisplayFilter &&
        this.hardwareLinearDisplaySupported(device, hdr, disposed, lost, layerFormat) &&
        u[40] === 0 && !sourceWindow && filter &&
        pairSource.width === u[6] && pairSource.height === u[7]) {
      const uniforms = u.slice()
      if (writeHardwareLinearDisplayTaps(uniforms, filter.radius)) {
        const slice = uniform(uniforms)
        const bind = this.bindHardwareLinear(device, dynamicUniformBindings, bindingCache, slice, pairSource, noteUnsubmittedTexture)
        const pass = resolveEncoder(args.encoder).beginRenderPass({
          colorAttachments: [{ view: bindingCache.view(targetTex), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
        })
        renderBundles.executeFullscreenQuad(pass, device, targetFormat, [this.hardwareLinearDisplayFilter], bind.group, bind.offsets, bind.resources, renderBundlesEnabled)
        pass.end()
        noteDraw(u[16], 1, target.width * target.height)
        return 'filter'
      }
    }
    return undefined
  }

  needsByteBoxPrepare(): boolean {
    return this.byteBoxRequested && !this.byteBoxScan && !this.byteBoxFailed
  }

  async prepareByteBoxScan(device: GPUDevice, assertOwner: (device: GPUDevice) => void, isActiveDevice: () => boolean) {
    try {
      const scan = await createByteBoxScan(device)
      assertOwner(device)
      this.byteBoxScan = scan
    } catch {
      if (isActiveDevice()) this.byteBoxFailed = true
    }
  }

  tryDispatchByteBox(
    encoder: EncoderSource,
    device: GPUDevice,
    bindingCache: InteractiveBindingCache,
    uniform: (u: Float32Array) => InteractiveUniformSlice,
    textures: Set<Texture>,
    noteDraw: (mode: number, draws: number, pixels: number) => void,
    u: Float32Array,
    inputs: Texture[],
    target: Texture,
    channels: number,
    region: Rect | undefined,
    sourceWindow: FilterSourceWindow | undefined,
    lost: boolean,
    disposed: boolean,
  ): boolean {
    if (region || sourceWindow || channels !== 15 || !target.variableFilterStorage || u[16] !== 22 ||
        !this.byteBoxScan || lost || disposed || !this.byteBoxRequested || inputs.length !== 2 ||
        !textures.has(inputs[0]) || !textures.has(target) || !canScanByteBox(u, inputs[0], target)) return false
    const slice = uniform(u)
    dispatchByteBoxScan(resolveEncoder(encoder), device, bindingCache, this.byteBoxScan, slice, inputs[0].resource as GPUTexture, target.resource as GPUTexture, u, target)
    noteDraw(22, 1, target.width * target.height)
    return true
  }

  needsImageAdjustPrepare(): boolean {
    return this.imageAdjustRequested && !this.imageAdjustPipeline && !this.imageAdjustFailed
  }

  async prepareImageAdjust(device: GPUDevice, managed: boolean, assertOwner: (device: GPUDevice) => void, isActiveDevice: () => boolean) {
    const format: 'rgba8unorm' | 'rgba32float' = managed ? 'rgba32float' : 'rgba8unorm'
    try {
      const pipeline = await createImageAdjustPipeline(device, format)
      assertOwner(device)
      this.imageAdjustPipeline = pipeline
    } catch {
      if (isActiveDevice()) this.imageAdjustFailed = true
    }
  }

  canAdjustImage(lost: boolean, disposed: boolean): boolean {
    return this.imageAdjustRequested && !!this.imageAdjustPipeline && !lost && !disposed
  }

  adjustImage(args: {
    device: GPUDevice
    lost: boolean
    disposed: boolean
    textures: Set<Texture>
    bindingCache: InteractiveBindingCache
    createFormat: (w: number, h: number, format: GPUTextureFormat, storage?: boolean) => Texture
    destroy: (texture: Texture) => void
    noteDraw: (mode: number, draws: number, pixels: number) => void
    source: Texture
    adjust: ImageAdjust
    encodedP3?: boolean
  }): Texture | undefined {
    const { device, lost, disposed, textures, bindingCache, createFormat, destroy, noteDraw, source, adjust, encodedP3 } = args
    const program = this.imageAdjustPipeline
    if (!this.imageAdjustRequested || !program || lost || disposed ||
        !textures.has(source) || source.binaryCoverage || source.scalarCoverage ||
        source.width < 1 || source.height < 1) return undefined
    const srcTex = source.resource as GPUTexture
    if (srcTex.format !== program.format) return undefined
    const target = createFormat(source.width, source.height, program.format, true)
    try {
      this.imageAdjustUniform ??= device.createBuffer({
        size: IMAGE_ADJUST_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      })
      // Encoded Display P3 float textures use the gamma 2.2 bookends, not the
      // linear working-space core (which would overexpose midtones by ~113/255).
      const linear = program.format === 'rgba32float' && !encodedP3
      const uniformData = packImageAdjustUniforms(adjust, linear)
      device.queue.writeBuffer(this.imageAdjustUniform, 0, uniformData)
      const group = device.createBindGroup({
        layout: program.layout,
        entries: [
          { binding: 0, resource: { buffer: this.imageAdjustUniform } },
          { binding: 1, resource: bindingCache.view(srcTex) },
          { binding: 2, resource: bindingCache.view(target.resource as GPUTexture) },
        ],
      })
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginComputePass()
      pass.setPipeline(program.pipeline)
      pass.setBindGroup(0, group)
      pass.dispatchWorkgroups(Math.ceil(source.width / 16), Math.ceil(source.height / 16))
      pass.end()
      device.queue.submit([encoder.finish()])
      noteDraw(60, 1, source.width * source.height)
      return target
    } catch {
      destroy(target)
      return undefined
    }
  }

  destroy() {
    this.imageAdjustUniform?.destroy()
    this.imageAdjustUniform = undefined
  }
}
