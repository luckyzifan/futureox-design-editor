import { afterEach, expect, test, vi } from 'vitest'
import { ColorPresenter } from './color-presenter'

afterEach(() => vi.unstubAllGlobals())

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
    unconfigure() {},
    getConfiguration() {
      if (request.missing) return null
      return request.actual ?? calls[calls.length - 1]
    },
  }
  const canvas = {
    getContext: () => (request.contextMissing ? null : context),
  }
  return { canvas: canvas as unknown as HTMLCanvasElement, calls }
}

function fakeGpu({ adapter = true } = {}) {
  const destroyed = vi.fn()
  const gpuDevice = {
    destroy: destroyed,
    lost: new Promise<void>(() => {}),
    limits: { maxTextureDimension2D: 8192 },
  }
  const requests: unknown[] = []
  const gpu = {
    // Every adapter request records its exact arguments so the host-owned
    // adapter policy is observable at the presenter boundary.
    requestAdapter: async (options: unknown) => {
      requests.push(options)
      return adapter ? { requestDevice: async () => gpuDevice } : null
    },
  }
  return { gpu, destroyed, requests }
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

function acceptingCanvas() {
  return fakeCanvas({}).canvas
}

test('an unnamed host requests the display adapter without any power preference', async () => {
  const { gpu, requests } = fakeGpu()
  stubGpuGlobals(gpu)
  const presenter = await ColorPresenter.create(acceptingCanvas())
  expect(requests, 'AUTO_MUST_SEND_NO_POWER_PREFERENCE').toEqual([undefined])
  expect(presenter.bitmapTransport).toBe(false)
  presenter.dispose()
})

test('the display adapter follows the same host preference as the render worker', async () => {
  for (const [preference, expected] of [['discrete', { powerPreference: 'high-performance' }],
    ['integrated', { powerPreference: 'low-power' }]] as const) {
    const { gpu, requests } = fakeGpu()
    stubGpuGlobals(gpu)
    const presenter = await ColorPresenter.create(acceptingCanvas(), false, preference)
    expect(requests, `${preference}_MUST_REQUEST_${expected.powerPreference}`).toEqual([expected])
    presenter.dispose()
  }
})