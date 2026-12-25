import { expect,test } from 'vitest'
import { ResidentUniforms } from './resident-uniforms'
test('persistent transform slots preserve old f32 packing and update only changed rows',()=>{
  const cache=new ResidentUniforms(4),a=[-0,.25,120,90,0,0,1,1,800,600,0,0],b=[3.1,7.2,80,50,0,0,1,1,800,600,0,0]
  cache.begin();cache.set(0,a);cache.set(1,b)
  const legacy=new Float32Array(128);legacy.set(Float32Array.from(a));legacy.set(Float32Array.from(b),64)
  expect(new Uint8Array(cache.changed()!.data.buffer,0,512)).toEqual(new Uint8Array(legacy.buffer))
  cache.begin();cache.set(0,a);cache.set(1,b);expect(cache.changed()).toBeUndefined()
  cache.begin();cache.set(0,a);cache.set(1,[...b.slice(0,1),8.25,...b.slice(2)])
  expect(cache.changed()!.offset).toBe(256);expect(cache.changed()!.data.byteLength).toBe(256)
  cache.begin();cache.set(0,[0,...a.slice(1)]);expect(cache.changed()!.offset).toBe(0)
  expect(()=>cache.set(4,a)).toThrow('slot')
})

import { afterEach, vi } from 'vitest'
afterEach(() => vi.unstubAllEnvs())

test.each([undefined, '0', 'true', '1'])('sparse uploads default ON with "0" kill switch and retain f32 bits (%s)', flag => {
  vi.stubEnv('VITE_DESIGN_SPARSE_TRANSFORM_UPLOAD', flag)
  const cache = new ResidentUniforms(512), device = new Float32Array(512 * 64)
  const write = vi.fn((offset: number, data: Float32Array) => device.set(data, offset / 4))
  const values = [-0, .2, .3, 1, 0, 0, 1, 1, 200, 300, 0, 0]
  cache.begin()
  cache.set(511, values)
  cache.set(0, values)
  const sparse = flag !== '0'
  expect(cache.upload(write)).toBe(sparse ? 2 * 48 : 511 * 256 + 48)
  expect(write).toHaveBeenCalledTimes(sparse ? 2 : 1)
  expect(new Uint32Array(device.buffer)).toEqual(new Uint32Array(cache.data.buffer))
  cache.begin()
  cache.set(0, values)
  expect(cache.upload(write)).toBe(0)
  expect(cache.upload(write, 2)).toBe(512)
})

test('partial failure forces complete repair and fragmented writes collapse before submission', () => {
  vi.stubEnv('VITE_DESIGN_SPARSE_TRANSFORM_UPLOAD', '1')
  const cache = new ResidentUniforms(512), values = Array(12).fill(.25)
  cache.begin()
  cache.set(0, values)
  cache.set(480, values)
  expect(() => cache.upload(offset => { if (offset) throw Error('rejected') })).toThrow('rejected')
  cache.begin()
  const write = vi.fn()
  expect(cache.upload(write)).toBe(cache.data.byteLength)
  cache.begin()
  for (let i = 1; i < 10; i++) cache.set(i * 32, values)
  expect(cache.upload(write)).toBe(256 * 256 + 48)
  expect(write).toHaveBeenCalledTimes(2)
})

test('set12 matches set bit-for-bit including signed zero dirty detection and bounds guards', () => {
  const viaArray = new ResidentUniforms(4), viaScalar = new ResidentUniforms(4)
  const a: [number, number, number, number, number, number, number, number, number, number, number, number] =
    [-0, 0.25, 120, 90, 0, 0, 1, 1, 800, 600, 0, 0]
  const b: [number, number, number, number, number, number, number, number, number, number, number, number] =
    [3.1, 7.2, 80, 50, 0.125, 0.25, 0.5, 0.75, 800, 600, 1, 0]
  viaArray.begin(); viaArray.set(0, a); viaArray.set(1, b)
  viaScalar.begin(); viaScalar.set12(0, ...a); viaScalar.set12(1, ...b)
  expect(new Uint32Array(viaScalar.data.buffer)).toEqual(new Uint32Array(viaArray.data.buffer))
  const scalar = viaScalar.changed(), array = viaArray.changed()
  if (!scalar || !array) throw new Error('Both paths must emit an upload')
  expect(scalar.offset).toBe(array.offset)
  expect(scalar.data.byteLength).toBe(array.data.byteLength)
  viaScalar.begin(); viaScalar.set12(0, ...a); viaScalar.set12(1, ...b)
  expect(viaScalar.changed()).toBeUndefined()
  viaScalar.begin(); viaScalar.set12(0, 0, 0.25, 120, 90, 0, 0, 1, 1, 800, 600, 0, 0)
  expect(viaScalar.changed()?.offset).toBe(0)
  expect(() => viaScalar.set12(4, ...a)).toThrow('slot')
})
