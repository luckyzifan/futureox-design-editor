import { afterEach, expect, test, vi } from 'vitest'
import {
  ReadbackStagingPool,
  READBACK_STAGING_MAX_BUFFERS,
  READBACK_STAGING_MAX_BYTES,
} from './readback-staging-pool'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

/** Test view of the stubbed GPUBuffer (WebGPU types omit the JS-tracked state). */
const fake = (buffer: GPUBuffer) => buffer as unknown as { size: number; mapped: boolean; destroyed: boolean }

/** Pool lifecycle only: no GPU. Buffers track mapped/destroyed state so the
 * tests can prove a pooled buffer was unmapped before it could be re-leased. */
function fixture(enabled = true) {
  vi.stubGlobal('GPUBufferUsage', { COPY_DST: 8, MAP_READ: 1 })
  const created: {
    size: number; mapped: boolean; destroyed: boolean
    mapAsync: ReturnType<typeof vi.fn>; getMappedRange: ReturnType<typeof vi.fn>
    unmap: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn>
  }[] = []
  const device = {
    createBuffer: vi.fn((descriptor: { size: number; usage: number }) => {
      const buffer = {
        size: descriptor.size, mapped: false, destroyed: false,
        mapAsync: vi.fn(async () => { buffer.mapped = true }),
        getMappedRange: vi.fn(() => new ArrayBuffer(descriptor.size)),
        unmap: vi.fn(() => { buffer.mapped = false }),
        destroy: vi.fn(() => { buffer.destroyed = true }),
      }
      created.push(buffer)
      return buffer
    }),
  }
  return { pool: new ReadbackStagingPool(enabled), device, created }
}

test('reuses an unmapped buffer of the same exact size class', () => {
  const f = fixture()
  const first = f.pool.acquire(f.device as unknown as GPUDevice, 4096)
  expect(f.device.createBuffer).toHaveBeenCalledTimes(1)
  expect(first.buffer.size).toBe(4096)
  f.pool.release(first, false)
  expect(fake(first.buffer).destroyed).toBe(true)

  const second = f.pool.acquire(f.device as unknown as GPUDevice, 4096)
  expect(second.buffer).not.toBe(first.buffer)
  expect(f.device.createBuffer).toHaveBeenCalledTimes(2)

  f.pool.release(second, true)
  const third = f.pool.acquire(f.device as unknown as GPUDevice, 4096)
  expect(third.buffer).toBe(second.buffer)
  expect(f.device.createBuffer).toHaveBeenCalledTimes(2)
  expect(fake(third.buffer).mapped).toBe(false)
  expect(f.pool.stats()).toMatchObject({ readbackPoolHits: 1, readbackPoolMisses: 2 })
  f.pool.release(third, true)
})

test('never hands the same buffer to two leases, and sizes never alias', () => {
  const f = fixture()
  const a = f.pool.acquire(f.device as unknown as GPUDevice, 4096)
  const b = f.pool.acquire(f.device as unknown as GPUDevice, 4096)
  expect(a.buffer).not.toBe(b.buffer)
  const c = f.pool.acquire(f.device as unknown as GPUDevice, 8192)
  expect(c.buffer.size).toBe(8192)

  f.pool.release(a, true)
  f.pool.release(c, true)
  const again = f.pool.acquire(f.device as unknown as GPUDevice, 8192)
  expect(again.buffer).toBe(c.buffer)
  const same = f.pool.acquire(f.device as unknown as GPUDevice, 4096)
  expect(same.buffer).toBe(a.buffer)
  expect(f.pool.leasedBuffers).toBe(3)
  expect(() => f.pool.release(a, true)).toThrow('released twice')
  f.pool.release(b, true); f.pool.release(again, true); f.pool.release(same, true)
})

test('stays bounded by idle buffer count and pooled bytes', () => {
  const f = fixture()
  const bufferCap = Array.from({ length: READBACK_STAGING_MAX_BUFFERS + 2 }, () =>
    f.pool.acquire(f.device as unknown as GPUDevice, 4096))
  for (const lease of bufferCap) f.pool.release(lease, true)
  expect(f.pool.pooledBuffers).toBe(READBACK_STAGING_MAX_BUFFERS)
  expect(bufferCap.filter(lease => fake(lease.buffer).destroyed)).toHaveLength(2)

  const f2 = fixture()
  const size = READBACK_STAGING_MAX_BYTES / 4
  const byteCap = Array.from({ length: 5 }, () => f2.pool.acquire(f2.device as unknown as GPUDevice, size))
  for (const lease of byteCap) f2.pool.release(lease, true)
  expect(f2.pool.pooledBytes).toBe(READBACK_STAGING_MAX_BYTES)
  expect(f2.pool.pooledBuffers).toBe(4)
  expect(byteCap.filter(lease => fake(lease.buffer).destroyed)).toHaveLength(1)
})

test('idle reclaim destroys only pooled buffers and keeps live leases safe to return', () => {
  const f = fixture()
  const idle = f.pool.acquire(f.device as unknown as GPUDevice, 4096)
  f.pool.release(idle, true)
  const inFlight = f.pool.acquire(f.device as unknown as GPUDevice, 6144)
  expect(f.pool.pooledBuffers).toBe(1)

  f.pool.clearIdle()
  expect(fake(idle.buffer).destroyed).toBe(true)
  expect(fake(inFlight.buffer).destroyed).toBe(false)
  expect(f.pool.pooledBuffers).toBe(0)
  expect(f.pool.pooledBytes).toBe(0)
  expect(f.pool.leasedBuffers).toBe(1)

  // A pre-reclaim lease must not repopulate the pool, but it is not double-destroyed.
  f.pool.release(inFlight, true)
  expect(fake(inFlight.buffer).destroyed).toBe(true)
  expect(f.pool.pooledBuffers).toBe(0)
  expect(f.pool.leasedBuffers).toBe(0)
  expect(() => f.pool.release(inFlight, true)).toThrow('released twice')

  const next = f.pool.acquire(f.device as unknown as GPUDevice, 4096)
  f.pool.release(next, true)
  expect(f.pool.pooledBuffers).toBe(1)
})

test('teardown destroys idle staging and refuses late repooling', () => {
  const f = fixture()
  const idle = f.pool.acquire(f.device as unknown as GPUDevice, 4096)
  f.pool.release(idle, true)
  // A different size keeps the 4096 buffer idle while the 6144 lease is out.
  const inFlight = f.pool.acquire(f.device as unknown as GPUDevice, 6144)
  expect(f.pool.pooledBuffers).toBe(1)

  f.pool.destroy()
  expect(fake(idle.buffer).destroyed).toBe(true)
  expect(fake(inFlight.buffer).destroyed).toBe(true)
  expect(f.pool.pooledBuffers).toBe(0)
  expect(f.pool.pooledBytes).toBe(0)
  expect(f.pool.leasedBuffers).toBe(0)

  f.pool.release(inFlight, true)
  expect(fake(inFlight.buffer).destroyed).toBe(true)
  expect(f.pool.pooledBuffers).toBe(0)
  expect(f.pool.leasedBuffers).toBe(0)
  expect(() => f.pool.release(inFlight, true)).toThrow('released twice')

  const revived = f.pool.acquire(f.device as unknown as GPUDevice, 4096)
  expect(f.pool.pooledBuffers).toBe(0)
  f.pool.release(revived, true)
  expect(f.pool.pooledBuffers).toBe(1)
})

test('negative control disables pooling without changing allocation size', () => {
  const f = fixture(false)
  const lease = f.pool.acquire(f.device as unknown as GPUDevice, 6144)
  expect(lease.buffer.size).toBe(6144)
  f.pool.release(lease, true)
  expect(f.pool.pooledBuffers).toBe(0)
  expect(fake(lease.buffer).destroyed).toBe(true)
  const second = f.pool.acquire(f.device as unknown as GPUDevice, 6144)
  expect(second.buffer).not.toBe(lease.buffer)
  expect(f.device.createBuffer).toHaveBeenCalledTimes(2)
  f.pool.release(second, true)
})

test('rejects invalid sizes instead of silently allocating', () => {
  const f = fixture()
  for (const bytes of [0, -4, 6, 1.5, Number.NaN])
    expect(() => f.pool.acquire(f.device as unknown as GPUDevice, bytes)).toThrow('Invalid readback staging size')
  expect(f.device.createBuffer).not.toHaveBeenCalled()
})