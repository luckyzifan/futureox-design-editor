import { expect, test } from 'vitest'
import { ownedTileBuffer, snapshotPagePng, transferableTileBuffer } from './tile-readback-transfer'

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

test('fresh CPU tile views transfer their exact owner and copy subviews or shared storage', () => {
  const owned = new Uint8Array([7, 5, 3, 1])
  expect(ownedTileBuffer(owned)).toBe(owned.buffer)

  const backing = new Uint8Array([1, 2, 3, 4, 5, 6])
  const view = backing.subarray(1, 5)
  const copied = ownedTileBuffer(view)
  expect(copied).not.toBe(view.buffer)
  expect(copied.byteLength).toBe(4)
  expect([...new Uint8Array(copied)]).toEqual([2, 3, 4, 5])
  expect([...backing]).toEqual([1, 2, 3, 4, 5, 6])

  const shared = new SharedArrayBuffer(8)
  new Uint8Array(shared).set([9, 8, 7, 6, 5, 4, 3, 2])
  const sharedView = new Uint8Array(shared, 2, 4)
  const snapshot = ownedTileBuffer(sharedView)
  expect(snapshot).toBeInstanceOf(ArrayBuffer)
  expect([...new Uint8Array(snapshot)]).toEqual([7, 6, 5, 4])
  expect([...new Uint8Array(shared)]).toEqual([9, 8, 7, 6, 5, 4, 3, 2])
})

test('#8080 a PNG snapshot consumes its fresh buffer but leaves pooled and shared sources untouched', async () => {
  const fresh = new Uint8Array([1, 2, 3])
  const blob = snapshotPagePng(fresh)
  expect(fresh.buffer.byteLength).toBe(0)
  expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([1, 2, 3])

  for (const buffer of [new ArrayBuffer(5), new SharedArrayBuffer(5)]) {
    const all = new Uint8Array(buffer)
    all.set([0, 1, 2, 3, 4])
    const snapshot = snapshotPagePng(all.subarray(1, 4))
    expect([...all]).toEqual([0, 1, 2, 3, 4])
    all.fill(9)
    expect([...new Uint8Array(await snapshot.arrayBuffer())]).toEqual([1, 2, 3])
  }
})
