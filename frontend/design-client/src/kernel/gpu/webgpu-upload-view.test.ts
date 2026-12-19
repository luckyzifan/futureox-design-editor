import { afterEach, expect, test, vi } from 'vitest'
import { WebGpuDriver } from './webgpu'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** Unmanaged GPU driver with a recording queue. The byte upload path is the
 * non-managed `writeTexture` branch; managed sampling converts to float32 and is
 * covered by its own suites. */
function fixture(managed = false) {
  vi.stubEnv('VITE_DESIGN_GAUSSIAN_AUTO', '0')
  vi.stubGlobal('OffscreenCanvas', class {})
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 1, RENDER_ATTACHMENT: 2, COPY_SRC: 4, COPY_DST: 8, STORAGE_BINDING: 16 })
  const writes: Array<{ target: unknown; data: unknown; layout?: unknown; size?: unknown }> = []
  const driver = new WebGpuDriver(managed)
  Object.assign(driver, {
    device: {
      limits: { maxTextureDimension2D: 8192 },
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      queue: { writeTexture: (target: unknown, data: unknown, layout?: unknown, size?: unknown) => { writes.push({ target, data, layout, size }) } },
    },
  })
  return { driver, writes }
}

const bytesOf = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 0xff)

test('an ordinary ArrayBuffer upload passes the caller view to writeTexture without an image-sized copy', () => {
  const f = fixture(), bytes = bytesOf(3 * 2 * 4)
  const texture = f.driver.uploadRgba8(bytes, 3, 2)
  expect(f.writes).toHaveLength(1)
  expect(f.writes[0].target).toMatchObject({ texture: texture.resource })
  const data = f.writes[0].data as Uint8Array
  // Identity, not just equality: the previous `new Uint8Array(bytes)` copied.
  expect(data).toBe(bytes)
  expect(data.buffer).toBe(bytes.buffer)
  expect(data.byteOffset).toBe(0)
  expect(data.byteLength).toBe(bytes.byteLength)
  expect([...data]).toEqual([...bytes])
})

test('a non-zero byteOffset subarray is uploaded as that exact view, not a re-offset copy', () => {
  const f = fixture(), raw = bytesOf(16), view = raw.subarray(4, 12)
  f.driver.uploadRgba8(view, 2, 1)
  const data = f.writes[0].data as Uint8Array
  expect(data).toBe(view)
  expect(data.buffer).toBe(raw.buffer)
  expect(data.byteOffset).toBe(4)
  expect(data.byteLength).toBe(8)
  expect([...data]).toEqual([...view])
})

test('a SharedArrayBuffer view uploads an identical private snapshot', () => {
  if (typeof SharedArrayBuffer !== 'function') return
  const f = fixture()
  const shared = new Uint8Array(new SharedArrayBuffer(8))
  shared.set([1, 2, 3, 4, 5, 6, 7, 8])
  f.driver.uploadRgba8(shared, 2, 1)
  const data = f.writes[0].data as Uint8Array
  // A shared buffer can be mutated by another thread mid-copy, so the driver
  // must snapshot it; the uploaded bytes stay identical.
  expect(data).not.toBe(shared)
  expect(data.buffer).not.toBe(shared.buffer)
  expect(data.buffer instanceof ArrayBuffer).toBe(true)
  expect([...data]).toEqual([...shared])
})

test('the atlas upload skips the copy for an ArrayBuffer and snapshots a shared view', () => {
  const f = fixture(), target = f.driver.create(2, 1), bytes = bytesOf(8)
  f.driver.uploadAtlasRgba8(target, 0, 0, 2, 1, bytes)
  expect(f.writes.at(-1)!.data).toBe(bytes)

  const shared = new Uint8Array(new SharedArrayBuffer(8))
  shared.set(bytes)
  f.driver.uploadAtlasRgba8(target, 0, 0, 2, 1, shared)
  const data = f.writes.at(-1)!.data as Uint8Array
  expect(data).not.toBe(shared)
  expect(data.buffer instanceof ArrayBuffer).toBe(true)
  expect([...data]).toEqual([...bytes])
})

test('the straight upload keeps compact rows and only snapshots shared bytes', () => {
  const f = fixture(true), width = 272, height = 2, bytes = bytesOf(width * height * 4)
  f.driver.uploadStraightSrgb8(bytes, width, height)
  expect(f.writes[0].layout).toEqual({ bytesPerRow: width * 4 })
  expect((f.writes[0].layout as { bytesPerRow: number }).bytesPerRow % 256).not.toBe(0)
  expect(f.writes[0].size).toEqual([width, height])
  expect(f.writes[0].data).toBe(bytes)
  expect((f.writes[0].data as Uint8Array).buffer).toBe(bytes.buffer)
  expect(f.writes[0].data).toBeInstanceOf(Uint8Array)
  expect([...(f.writes[0].data as Uint8Array)]).toEqual([...bytes])
  expect(f.writes[1].data).toBeInstanceOf(Uint8Array)
  expect(f.writes[1].layout).toEqual({ bytesPerRow: 1024 })

  const shared = new Uint8Array(new SharedArrayBuffer(bytes.length))
  shared.set(bytes)
  f.driver.uploadStraightSrgb8(shared, width, height)
  const data = f.writes[2].data as Uint8Array
  expect(data).not.toBe(shared)
  expect(data.buffer).not.toBe(shared.buffer)
  expect(data.buffer instanceof ArrayBuffer).toBe(true)
  expect([...data]).toEqual([...bytes])
})
