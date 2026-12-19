import { expect, test } from 'vitest'
import { SourceTileCache } from './source-tile-cache'

test('history counts aliased buffers and GPU handles once and retains the last owning submission', () => {
  const data = new Uint8Array(1024)
  const a = { width: 8, height: 8, gpuTile: 1, bytes: data.subarray(0,4), lastSubmission: 12 }
  const b = { ...a, lastSubmission: 2, bytes: data.subarray(4,8) }
  const cache = new SourceTileCache<typeof a>(1400)
  cache.set('a', a).set('b', b)
  expect(cache.bytes).toBe(1280)
  cache.delete('a')
  expect(cache.owns(1)).toBe(true)
  cache.set('b', { ...b, lastSubmission: 8 })
  const final = cache.get('b')
  cache.delete('b')
  expect(final?.lastSubmission).toBe(12)
  expect(cache.owns(1)).toBe(false)
  expect(cache.bytes).toBe(0)
})

test('history pressure uses bytes and a low watermark, independent of tile count', () => {
  const cache = new SourceTileCache(1024)
  const tile = { width: 8, height: 8, lastSubmission: 0 }
  for (let n=0; n<5; n++) cache.set(String(n), {...tile, gpuTile:n+1})
  expect(cache.underPressure).toBe(true)
  cache.delete('1')
  expect(cache.underPressure).toBe(true)
  cache.delete('0')
  expect(cache.underPressure).toBe(false)
  cache.set('2', {...tile, bytes: new Uint8Array(2048)})
  expect(cache.underPressure).toBe(true)
  cache.clear()
  expect(cache.bytes).toBe(0)
  expect(cache.underPressure).toBe(false)
})

test('pressure requests a lower target without dropping an owner or losing shared array references', () => {
  const cache = new SourceTileCache(2048)
  const shared = new ArrayBuffer(1024)
  cache.set('a', { width: 5, height: 5, bytes: new Uint8Array(shared, 0, 0), linear: new Float32Array(shared), lastSubmission: 0 })
  cache.set('b', { width: 8, height: 8, gpuTile: 3, lastSubmission: 9 })
  expect(cache.bytes).toBe(1280)
  expect(cache.underPressure).toBe(false)
  expect(cache.pressure()).toBe(true)
  expect(cache.size).toBe(2)
  cache.delete('a')
  expect(cache.bytes).toBe(256)
  expect(cache.underPressure).toBe(false)
  expect(cache.owns(3)).toBe(true)
})
