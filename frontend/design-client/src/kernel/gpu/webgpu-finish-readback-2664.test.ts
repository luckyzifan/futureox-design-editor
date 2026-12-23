import { afterEach, expect, test, vi } from 'vitest'
import { ReadbackStagingPool } from './readback-staging-pool'
import { WebGpuDriver } from './webgpu'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

type FakeBuffer = {
  size: number
  destroyed: boolean
  unmapped: boolean
  mapAsync: ReturnType<typeof vi.fn>
  getMappedRange: ReturnType<typeof vi.fn>
  unmap: ReturnType<typeof vi.fn>
  destroy: ReturnType<typeof vi.fn>
}

type FailureCase =
  | 'submit-throws'
  | 'wait-rejects'
  | 'device-lost'
  | 'validation-error'
  | 'validation-rejects'
  | 'admission-rejects'
  | 'timing-map-rejects'
  | 'readback-map-rejects'

function makeDriver(failure: FailureCase) {
  vi.stubGlobal('GPUBufferUsage', { COPY_DST: 8, MAP_READ: 1, QUERY_RESOLVE: 512, COPY_SRC: 4 })
  vi.stubGlobal('GPUMapMode', { READ: 1 })
  const createdBuffers: FakeBuffer[] = []
  const destroyedTextures: unknown[] = []
  const pool = new ReadbackStagingPool(true)

  const device = {
    createBuffer: vi.fn((descriptor: { size: number }) => {
      const idx = createdBuffers.length
      const buffer: FakeBuffer = {
        size: descriptor.size,
        destroyed: false,
        unmapped: false,
        mapAsync: vi.fn(async () => {
          // idx 0 is readback buffer, idx 1 is timingResolve, idx 2 is timingRead
          if (failure === 'timing-map-rejects' && idx === 2) throw new Error('timing mapAsync failed')
          if (failure === 'readback-map-rejects' && idx === 0) throw new Error('readback mapAsync failed')
        }),
        getMappedRange: vi.fn(() => new ArrayBuffer(descriptor.size)),
        unmap: vi.fn(() => { buffer.unmapped = true }),
        destroy: vi.fn(() => { buffer.destroyed = true }),
      }
      createdBuffers.push(buffer)
      return buffer
    }),
    popErrorScope: vi.fn(async () => {
      if (failure === 'validation-rejects') throw new Error('popErrorScope rejected')
      if (failure === 'validation-error') return { message: 'GPU validation failed' }
      return null
    }),
  }

  const encoder = {
    copyTextureToBuffer: vi.fn(),
    resolveQuerySet: vi.fn(),
    copyBufferToBuffer: vi.fn(),
  }

  const outputTexture = {
    width: 4,
    height: 4,
    bytes: 64,
    resource: { destroy: vi.fn() },
  }

  const driver = Object.create(WebGpuDriver.prototype) as Record<string, unknown>
  Object.defineProperty(driver, 'layerFormat', { configurable: true, get: () => 'rgba8unorm' })
  Object.assign(driver, {
    device,
    encoder,
    managed: false,
    readbackStaging: pool,
    timingQueries: {},
    timingRows: [{ mode: 1, radius: 0, width: 4, height: 4 }],
    timingSkipped: 0,
    finishTransientBytes: 0,
    residentFilterScratch: false,
    transientTargets: [],
    transient: [],
    transientBytes: 0,
    msaa: new Map(),
    imageTables: new Map(),
    errors: [],
    lost: false,
    resourceEpoch: 1,
    completedResourceEpoch: 0,
    presentationSubmissions: 0,
    commandSubmissions: 0,
    rasterReadbackBytes: 0,
    frameScopeOpen: true,
    admissionCompletion: failure === 'admission-rejects' ? Promise.resolve() : undefined,
    collectCompletedImageTables: vi.fn(),
    closeOver: vi.fn(),
    create: vi.fn(() => outputTexture),
    pass: vi.fn(),
    destroy: vi.fn((tex: unknown) => { destroyedTextures.push(tex) }),
    retiredImageTableSnapshot: vi.fn(() => []),
    canDeferImageTables: vi.fn(() => false),
    uploadUniforms: vi.fn(),
    submitEncoder: vi.fn(() => {
      if (failure === 'submit-throws') throw new Error('submitEncoder failed')
    }),
    byteTentSnapshot: vi.fn(() => []),
    waitForQueue: vi.fn(async () => {
      if (failure === 'wait-rejects') throw new Error('waitForQueue failed')
      if (failure === 'device-lost') driver.lost = true
    }),
    collectRetiredImageTables: vi.fn(),
    deferImageTables: vi.fn(),
    finishAdmissionCompletion: vi.fn(async () => {
      if (failure === 'admission-rejects') throw new Error('admission completion failed')
    }),
    shrinkCapacities: vi.fn(),
  })

  return { driver: driver as unknown as WebGpuDriver, device, pool, createdBuffers, destroyedTextures, outputTexture }
}

test.each<FailureCase>([
  'submit-throws',
  'wait-rejects',
  'device-lost',
  'validation-error',
  'validation-rejects',
  'admission-rejects',
  'timing-map-rejects',
  'readback-map-rejects',
])('WebGpuDriver.finish releases all ReadbackStagingPool leases and temporary GPU resources on %s (#2664)', async failure => {
  const { driver, device, pool, createdBuffers, destroyedTextures, outputTexture } = makeDriver(failure)
  const source = { width: 4, height: 4, bytes: 64, resource: {} } as never

  await expect(driver.finish(source, { x: 0, y: 0, w: 4, h: 4 }, 4, 4, true, undefined, false)).rejects.toThrow()

  // Every acquired staging lease must be returned (never leaked). Any failed lease is destroyed instead of repooled.
  expect(pool.leasedBuffers).toBe(0)
  expect(pool.pooledBuffers).toBe(failure === 'readback-map-rejects' ? 1 : 0)
  expect(createdBuffers.length).toBeGreaterThanOrEqual(3)
  // readbackLease (0), timingResolve (1), timingLease (2) must all be destroyed (unless timing succeeded before readback failed)
  expect(createdBuffers[0].destroyed).toBe(true)
  expect(createdBuffers[1].destroyed).toBe(true)
  if (failure !== 'readback-map-rejects') {
    expect(createdBuffers[2].destroyed).toBe(true)
  }
  expect(destroyedTextures).toEqual([outputTexture])
  // A failed frame must close exactly its validation scope so later frames
  // never inherit a stale error scope or stuck frame-open state.
  expect(device.popErrorScope).toHaveBeenCalledTimes(1)
  expect((driver as unknown as { frameScopeOpen: boolean }).frameScopeOpen).toBe(false)
})

test('invalid retained sample arguments close the frame validation scope before rejecting', async () => {
  const { driver, device } = makeDriver('validation-error')
  const source = { width: 4, height: 4, bytes: 64, resource: {} } as never
  await expect(driver.finish(source, { x: 0, y: 0, w: 4, h: 4 }, 4, 4, false, undefined, false, undefined, []))
    .rejects.toThrow('Invalid retained sample capture')
  expect(device.popErrorScope).toHaveBeenCalledTimes(1)
  expect((driver as unknown as { frameScopeOpen: boolean }).frameScopeOpen).toBe(false)
})
