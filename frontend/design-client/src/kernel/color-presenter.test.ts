import { afterEach, expect, test, vi } from 'vitest'
import { defaultColorSettings } from '../color'
import { ColorPresenter } from './color-presenter'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

type FakeConfiguration = Record<string, unknown>

function fakeCanvas(
  request: { actual?: FakeConfiguration; missing?: boolean; contextMissing?: boolean; configureThrows?: boolean },
) {
  const calls: FakeConfiguration[] = []
  const context = {
    configure(value: FakeConfiguration) {
      if (request.configureThrows) throw new TypeError('unsupported configuration')
      calls.push(value)
    },
    getConfiguration() {
      if (request.missing) return null
      return request.actual ?? calls[calls.length - 1]
    },
    getCurrentTexture: () => ({}),
    unconfigure() {},
  }
  const canvas = {
    getContext: () => (request.contextMissing ? null : context),
    dataset: {},
  }
  return { canvas: canvas as unknown as HTMLCanvasElement, calls }
}

function fakeGpu({ adapter = true } = {}) {
  const destroyed = vi.fn()
  const writeTexture = vi.fn((_target: unknown, _data: Uint16Array) => {})
  const gpuDevice = {
    destroy: destroyed,
    lost: new Promise<void>(() => {}),
    limits: { maxTextureDimension2D: 8192 },
    queue: { writeTexture, onSubmittedWorkDone: async () => {} },
    pushErrorScope() {},
    popErrorScope: async () => null,
  }
  const gpu = {
    requestAdapter: async () => (adapter ? { requestDevice: async () => gpuDevice } : null),
  }
  return { gpu, destroyed, writeTexture }
}

function stubGpuGlobals(gpu: unknown) {
  vi.stubGlobal('navigator', gpu === undefined ? {} : { gpu })
  vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 1, COPY_DST: 2, COPY_SRC: 4 })
}

test('a rejected tone mapping fails the float surface with a structured code', async () => {
  const { canvas } = fakeCanvas({
    actual: {
      format: 'rgba16float',
      colorSpace: 'srgb',
      alphaMode: 'premultiplied',
      toneMapping: { mode: 'standard' },
    },
  })
  const { gpu, destroyed } = fakeGpu()
  stubGpuGlobals(gpu)
  vi.stubGlobal('window', { matchMedia: (query: string) => ({ matches: query.includes('dynamic-range') }) })
  await expect(ColorPresenter.create(canvas, true)).rejects.toMatchObject({ code: 'tone-mapping' })
  expect(destroyed).toHaveBeenCalledTimes(1)
})

test('a silently narrowed color space fails instead of presenting wrong colors', async () => {
  const { canvas } = fakeCanvas({
    actual: {
      format: 'rgba16float',
      colorSpace: 'srgb',
      alphaMode: 'premultiplied',
      toneMapping: { mode: 'standard' },
    },
  })
  const { gpu } = fakeGpu()
  stubGpuGlobals(gpu)
  // The host reports a wide-gamut display, so the request must keep display-p3.
  vi.stubGlobal('window', { coreDesktop: { version: 1, renderPolicy: { cpuOnly: false, display: { colorSpace: 'display-p3' } } } })
  await expect(ColorPresenter.create(canvas)).rejects.toMatchObject({ code: 'color-space' })
})

test('an opaque or missing surface configuration is rejected, not assumed', async () => {
  const opaque = fakeCanvas({
    actual: { format: 'rgba16float', colorSpace: 'srgb', alphaMode: 'opaque' },
  })
  const { gpu } = fakeGpu()
  stubGpuGlobals(gpu)
  vi.stubGlobal('window', {})
  await expect(ColorPresenter.create(opaque.canvas)).rejects.toMatchObject({ code: 'alpha-mode' })

  const missing = fakeCanvas({ missing: true })
  await expect(ColorPresenter.create(missing.canvas)).rejects.toMatchObject({ code: 'configuration-missing' })

  const noSurface = fakeCanvas({ contextMissing: true })
  await expect(ColorPresenter.create(noSurface.canvas)).rejects.toMatchObject({ code: 'surface-unavailable' })

  const rejected = fakeCanvas({ configureThrows: true })
  await expect(ColorPresenter.create(rejected.canvas)).rejects.toMatchObject({ code: 'configure-rejected' })
})

test('absent WebGPU or adapters report their own codes so the renderer can fall back to SDR', async () => {
  stubGpuGlobals(undefined)
  await expect(ColorPresenter.create(fakeCanvas({}).canvas)).rejects.toMatchObject({ code: 'webgpu-unavailable' })

  stubGpuGlobals(fakeGpu({ adapter: false }).gpu)
  await expect(ColorPresenter.create(fakeCanvas({}).canvas)).rejects.toMatchObject({ code: 'adapter-unavailable' })
})

test.each([
  [undefined, undefined],
  ['discrete', { powerPreference: 'high-performance' }],
  ['integrated', { powerPreference: 'low-power' }],
] as const)('requests the display adapter with the host preference %s', async (preference, options) => {
  const { gpu } = fakeGpu()
  const adapter = vi.spyOn(gpu, 'requestAdapter')
  stubGpuGlobals(gpu)
  vi.stubGlobal('window', {})
  const presenter = await ColorPresenter.create(fakeCanvas({}).canvas, false, preference)
  try {
    expect(adapter).toHaveBeenCalledExactlyOnceWith(options)
  } finally {
    presenter.dispose()
  }
})

test.each([false, true])('uploads the exact encoded view even when its backing buffer is shared (%s)', async shared => {
  const { gpu, writeTexture } = fakeGpu()
  stubGpuGlobals(gpu)
  vi.stubGlobal('window', {})
  const presenter = await ColorPresenter.create(fakeCanvas({}).canvas)
  const storage = shared ? new SharedArrayBuffer(16) : new ArrayBuffer(16)
  const half = new Uint16Array(storage, 4, 4)
  half.set([0x3c00, 0x8000, 0x3800, 0x3c00])
  vi.spyOn(presenter as unknown as { encodeHalf(): Uint16Array }, 'encodeHalf').mockReturnValue(half)
  try {
    await presenter.present(new Float32Array(4), 1, 1, defaultColorSettings())
    expect(writeTexture).toHaveBeenCalledTimes(1)
    const upload = writeTexture.mock.calls[0][1]
    expect(upload).toEqual(half)
    if (shared) expect(upload.buffer).toBeInstanceOf(ArrayBuffer)
    else {
      expect(upload.buffer).toBe(storage)
      expect(upload.byteOffset).toBe(half.byteOffset)
    }
  } finally { presenter.dispose() }
})
