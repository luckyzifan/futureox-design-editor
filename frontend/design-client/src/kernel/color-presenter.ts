import { adapterPowerPreference, type GpuAdapterPreference } from './render-policy'
/// <reference types="@webgpu/types" />
import {
  color_encode_display,
  float16_decode,
} from '../generated/design-kernel/design_kernel'
import { defaultColorSettings, type ColorSettings } from '../color'
import { currentDisplayPresentation } from './host-display-policy'
import { encodeDisplayHalfFloat } from './display-encode'
import type { DisplayEncodeLane } from './display-encode-channel'
import { DisplayEncodeChannel } from './display-encode-channel'
import { displaySurfaceColorSpace } from './display-presentation-plan'
import {
  FloatDisplayError,
  floatCanvasConfigurationMismatch,
  floatCanvasExpectation,
} from './float-canvas-configuration'

/** Per-device presenter group: forks share the reference count and, strictly
 * opt-in, one display-encode Worker. */
type PresenterShared = {
  references: number
  encode?: DisplayEncodeChannel
  encodeUnavailable?: FloatDisplayError
}

/** Strict opt-in evaluator, exported pure for negative-control tests: only the
 * exact string `'1'` enables the worker encode. Every other value — unset,
 * `'0'`, `'true'`, numeric `1`, `true` — keeps the synchronous main-thread
 * encode, which is bit-identical by construction. */
export function workerDisplayEncodeEnabled(env: Readonly<Record<string, unknown>>): boolean {
  return env.VITE_DESIGN_HDR_WORKER_ENCODE === '1'
}

/** Display encoding is separate from composition. A tiny transport probe guards
 * the fast ImageBitmap route; browsers that clamp it retain float readback. */
export class ColorPresenter {
  private lost = false
  private disposed = false
  bitmapTransport = false
  private cachedSettings?: {
    source: ColorSettings; json: string; keys: number; order: number; documentSpace: string;
    referenceWhiteNits: number; peakLuminanceNits: number; compositingSpace?: 'display-p3' | null;
  }
  /** This presenter's serial present stream on the shared encode Worker.
   * Forks (progressive tiles) present concurrently on their own lanes. */
  private readonly encodeLane: DisplayEncodeLane = {}
  private constructor(
    private canvas: HTMLCanvasElement,
    private device: GPUDevice,
    private context: GPUCanvasContext,
    public space: 'srgb' | 'display-p3',
    public hdr: boolean,
    /** Host launch policy bit. It only permits float/HDR display payloads; the
     * presenter still narrows the actual tone mapping to the display. */
    private hdrCompositing: boolean,
    private shared: PresenterShared = { references: 1 },
  ) {
    device.lost.then(() => {
      this.lost = true
    })
  }
  private writeDataset(key: string, value: string) {
    if (this.canvas.dataset[key] !== value) this.canvas.dataset[key] = value
  }

  private settingsJsonFor(settings: ColorSettings) {
    const plain = settings !== null && typeof settings === 'object' && !Array.isArray(settings) &&
      (Object.getPrototypeOf(settings) === Object.prototype || Object.getPrototypeOf(settings) === null) &&
      !('toJSON' in settings)
    if (!plain) { this.cachedSettings = undefined; return JSON.stringify(settings) }
    const keys = Object.keys(settings)
    let order = 0
    let recognized = true
    for (const key of keys) {
      const code = key === 'documentSpace' ? 0 : key === 'referenceWhiteNits' ? 1 : key === 'peakLuminanceNits' ? 2 : key === 'compositingSpace' ? 3 : -1
      if (code < 0) { recognized = false; break }
      order = (order << 3) | (code + 1)
    }
    const cached = this.cachedSettings
    if (recognized && cached && cached.source === settings && cached.keys === keys.length &&
        cached.order === order && cached.documentSpace === settings.documentSpace &&
        Object.is(cached.referenceWhiteNits, settings.referenceWhiteNits) &&
        Object.is(cached.peakLuminanceNits, settings.peakLuminanceNits) &&
        cached.compositingSpace === settings.compositingSpace)
      return cached.json
    const json = JSON.stringify(settings)
    if (recognized) this.cachedSettings = { source: settings, json, keys: keys.length, order,
      documentSpace: settings.documentSpace, referenceWhiteNits: settings.referenceWhiteNits,
      peakLuminanceNits: settings.peakLuminanceNits, compositingSpace: settings.compositingSpace }
    else this.cachedSettings = undefined
    return json
  }

  private configure(space: 'srgb' | 'display-p3' = this.space, hdr: boolean = this.hdr) {
    const toneMapping = hdr ? 'extended' : 'standard'
    try {
      this.context.configure({
        device: this.device,
        format: 'rgba16float',
        usage:
          GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
        alphaMode: 'premultiplied',
        colorSpace: space,
        toneMapping: { mode: toneMapping },
      })
    } catch {
      throw new FloatDisplayError('浏览器拒绝浮点显示配置', 'configure-rejected')
    }
    const mismatch = floatCanvasConfigurationMismatch(
      this.context.getConfiguration(),
      floatCanvasExpectation(space, toneMapping),
    )
    if (mismatch) throw new FloatDisplayError(`浏览器未接受浮点显示配置（${mismatch}）`, mismatch)
  }
  static async create(canvas: HTMLCanvasElement, hdrCompositing = false, gpuAdapterPreference?: GpuAdapterPreference) {
    if (!navigator.gpu)
      throw new FloatDisplayError('显示端无 WebGPU，使用 sRGB SDR 预览', 'webgpu-unavailable')
    const powerPreference = adapterPowerPreference(gpuAdapterPreference)
    const adapter = await navigator.gpu.requestAdapter(powerPreference === undefined ? undefined : { powerPreference })
    if (!adapter || adapter.info?.isFallbackAdapter === true)
      throw new FloatDisplayError('显示端无 GPU 适配器，使用 sRGB SDR 预览', 'adapter-unavailable')
    const device = await adapter.requestDevice()
    try {
      const context = canvas.getContext('webgpu')
      if (!context) throw new FloatDisplayError('无法创建浮点显示表面', 'surface-unavailable')
      const display = currentDisplayPresentation()
      const presenter = new ColorPresenter(
        canvas,
        device,
        context,
        // This is the only surface that encodes into the presentation space
        // (`encodeDisplayHalfFloat` below); every compositor-owned
        // canvas stays tagged sRGB because its shaders emit sRGB primaries.
        displaySurfaceColorSpace('presentation-encoded', display),
        hdrCompositing && display.extendedRange,
        hdrCompositing,
      )
      presenter.configure()
      try {
        presenter.bitmapTransport = await presenter.probeBitmap()
      } catch {
        presenter.bitmapTransport = false
      }
      return presenter
    } catch (error) {
      device.destroy()
      throw error
    }
  }
  private async done() {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        this.device.queue.onSubmittedWorkDone(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            this.device.destroy()
            reject(new Error('显示 GPU 超时'))
          }, 10000)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
  private prepare(width: number, height: number) {
    if (this.lost || this.disposed) throw new FloatDisplayError('浮点显示设备已关闭', 'device-lost')
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
      throw new Error('浮点显示尺寸无效')
    if (
      width > this.device.limits.maxTextureDimension2D ||
      height > this.device.limits.maxTextureDimension2D
    )
      throw new Error('浮点显示尺寸超限')
    const display = currentDisplayPresentation(),
      hdr = this.hdrCompositing && display.extendedRange
    if (display.space !== this.space || hdr !== this.hdr) {
      this.configure(display.space, hdr)
      this.space = display.space
      this.hdr = hdr
    }
    if (this.canvas.width !== width) this.canvas.width = width
    if (this.canvas.height !== height) this.canvas.height = height
    this.writeDataset('colorSpace', this.space)
    this.writeDataset('dynamicRange', this.hdr ? 'extended' : 'standard')
    this.writeDataset('displayMode', 'float16')
    this.writeDataset('displayBits', '16')
    this.writeDataset('workingSpace', 'srgb-linear')
  }
  private async copyBitmap(bitmap: ImageBitmap, width: number, height: number, capture = false) {
    this.prepare(width, height)
    this.device.pushErrorScope('validation')
    const texture = this.context.getCurrentTexture()
    let scopeOpen = true
    let buffer: GPUBuffer | undefined
    const stride = Math.ceil((width * 8) / 256) * 256
    try {
      this.device.queue.copyExternalImageToTexture(
        { source: bitmap },
        { texture, colorSpace: this.space, premultipliedAlpha: true },
        [width, height],
      )
      if (capture) {
        if (width * height > 4096) throw new Error('显示传输探针尺寸超限')
        buffer = this.device.createBuffer({
          size: stride * height,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        })
        const encoder = this.device.createCommandEncoder()
        encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: stride }, [width, height])
        this.device.queue.submit([encoder.finish()])
      }
      await this.done()
      const error = await this.device.popErrorScope()
      scopeOpen = false
      if (error) throw new Error(error.message)
      if (buffer) {
        await buffer.mapAsync(GPUMapMode.READ)
        const bytes = new Uint8Array(buffer.getMappedRange()),
          packed = new Uint8Array(width * height * 8)
        for (let y = 0; y < height; y++)
          packed.set(bytes.subarray(y * stride, y * stride + width * 8), y * width * 8)
        return float16_decode(new Uint16Array(packed.buffer))
      }
      return undefined
    } finally {
      buffer?.destroy()
      if (scopeOpen) await this.device.popErrorScope()
    }
  }
  private async probeBitmap() {
    const source = new OffscreenCanvas(2, 1),
      context = source.getContext('webgpu')
    if (!context) return false
    let bitmap: ImageBitmap | undefined
    try {
      context.configure({
        device: this.device,
        format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST,
        colorSpace: 'srgb',
        alphaMode: 'premultiplied',
        toneMapping: { mode: 'extended' },
      })
      if (context.getConfiguration()?.toneMapping?.mode !== 'extended') return false
      const values = new Float32Array([4, 2, 1, 1, 0.5, -0.025, 0.125, 0.5]),
        settings = JSON.stringify(defaultColorSettings())
      // The probe uses the one shared display encode, exactly like present().
      const encoded = encodeDisplayHalfFloat(values, settings, 'srgb')
      this.device.queue.writeTexture(
        { texture: context.getCurrentTexture() },
        encoded,
        { bytesPerRow: 16 },
        [2, 1],
      )
      await this.done()
      bitmap = source.transferToImageBitmap()
      const actual = await this.copyBitmap(bitmap, 2, 1, true),
        expected = color_encode_display(values, settings, this.space)
      return (
        !!actual &&
        actual.length === expected.length &&
        actual.every((v, i) => Number.isFinite(v) && Math.abs(v - expected[i]) < 0.008)
      )
    } finally {
      bitmap?.close()
      context.unconfigure()
    }
  }
  async presentBitmap(bitmap: ImageBitmap, width: number, height: number) {
    if (!this.bitmapTransport) throw new Error('位图未通过扩展范围传输验证')
    await this.copyBitmap(bitmap, width, height)
    this.writeDataset('transport', 'extended-image-bitmap')
  }
  async present(linear: Float32Array, width: number, height: number, settings: ColorSettings) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
      throw new Error('浮点显示尺寸无效')
    if (linear.length !== width * height * 4) throw new Error('浮点显示尺寸不匹配')
    this.prepare(width, height)
    this.writeDataset('workingSpace', settings.compositingSpace ?? 'srgb-linear')
    const half = await this.encodeHalf(linear, this.settingsJsonFor(settings))
    if (this.lost || this.disposed) throw new FloatDisplayError('浮点显示设备已关闭', 'device-lost')
    const upload = half instanceof Uint16Array && half.buffer instanceof ArrayBuffer
      ? new Uint16Array(half.buffer, half.byteOffset, half.length)
      : new Uint16Array(half)
    this.device.pushErrorScope('validation')
    let scopeError: GPUError | null = null
    try {
      this.device.queue.writeTexture(
        { texture: this.context.getCurrentTexture() },
        upload,
        { bytesPerRow: width * 8 },
        [width, height],
      )
      await this.done()
    } finally {
      try { scopeError = await this.device.popErrorScope() } catch { scopeError = null }
    }
    if (scopeError) throw new Error(scopeError.message)
    this.writeDataset('transport', 'linear-float-buffer')
  }
  /** Strict opt-in read at use time: only the exact string `'1'` moves the
   * display encode off the main thread. Unset, `'0'`, `'true'` or numeric `1`
   * keep today's synchronous path, bit-identical by construction. */
  private workerEncodeEnabled() {
    return workerDisplayEncodeEnabled(import.meta.env)
  }
  /** The single encode entry. Both branches run the one shared pure
   * `encodeDisplayHalfFloat` sequence — the worker realm imports the same
   * module — so the returned half-float bytes are bit-identical; only the
   * thread differs. Worker unavailability is sticky and fails closed with a
   * structured error (existing HDR failure semantics), never a silent
   * fallback. */
  private encodeHalf(
    linear: Float32Array,
    settingsJson: string,
  ): Uint16Array | Promise<Uint16Array> {
    if (!this.workerEncodeEnabled()) return encodeDisplayHalfFloat(linear, settingsJson, this.space)
    const shared = this.shared
    if (shared.encodeUnavailable) throw shared.encodeUnavailable
    try {
      shared.encode ??= DisplayEncodeChannel.create()
    } catch {
      shared.encodeUnavailable = new FloatDisplayError(
        '显示编码 Worker 不可用',
        'encode-worker-unavailable',
      )
      throw shared.encodeUnavailable
    }
    return shared.encode.encode(this.encodeLane, linear, settingsJson, this.space)
  }
  fork(canvas: HTMLCanvasElement) {
    if (this.lost || this.disposed) throw new FloatDisplayError('浮点显示设备已关闭', 'device-lost')
    const context = canvas.getContext('webgpu')
    if (!context) throw new FloatDisplayError('无法创建浮点显示表面', 'surface-unavailable')
    this.shared.references++
    const presenter = new ColorPresenter(
      canvas,
      this.device,
      context,
      this.space,
      this.hdr,
      this.hdrCompositing,
      this.shared,
    )
    try {
      presenter.configure()
      presenter.bitmapTransport = this.bitmapTransport
      return presenter
    } catch (error) {
      presenter.dispose()
      throw error
    }
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.shared.encode?.releaseLane(this.encodeLane)
    this.context.unconfigure()
    if (--this.shared.references === 0) {
      // The shared encode Worker terminates with the last presenter of the
      // device group (component unmount or float surface close).
      this.shared.encode?.dispose()
      this.device.destroy()
    }
  }
}
