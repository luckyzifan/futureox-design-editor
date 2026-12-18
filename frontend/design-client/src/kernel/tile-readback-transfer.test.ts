import { expect, test } from 'vitest'
import { transferableTileBuffer } from './tile-readback-transfer'

test('fresh tile readbacks transfer their owning buffer without copying', () => {
  const linear = new ArrayBuffer(16)
  new Uint32Array(linear).set([1, 2, 3, 4])
  expect(transferableTileBuffer(linear, false)).toBe(linear)
  expect(new Uint32Array(linear).slice()).toEqual(new Uint32Array([1, 2, 3, 4]))
  expect(transferableTileBuffer(undefined, false)).toBeUndefined()
})

test('retained cache payloads keep an independent copy and leave the cache bytes attached', () => {
  const cached = new ArrayBuffer(12)
  new Uint8Array(cached).set([9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 255, 128])
  const sent = transferableTileBuffer(cached, true)
  expect(sent).not.toBe(cached)
  expect(sent?.byteLength).toBe(cached.byteLength)
  expect(new Uint8Array(sent!)).toEqual(new Uint8Array(cached))
  // Simulate main-thread ownership consuming the transferred copy.
  structuredClone(sent, { transfer: [sent!] })
  expect(cached.byteLength).toBe(12)
  expect([...new Uint8Array(cached)]).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 255, 128])
})

test('shared tile readbacks are snapshotted into private transferable storage', () => {
  const shared = new SharedArrayBuffer(16)
  const src = new Uint32Array(shared)
  src.set([1, 3, 5, 7])
  for (const retained of [false, true]) {
    const sent = transferableTileBuffer(shared, retained)
    expect(sent).toBeInstanceOf(ArrayBuffer)
    if (!sent) throw Error('Missing tile bytes')
    const delivered = structuredClone(sent, { transfer: [sent] })
    expect([...new Uint32Array(delivered)]).toEqual([...src])
    expect(shared.byteLength).toBe(16)
  }
})
