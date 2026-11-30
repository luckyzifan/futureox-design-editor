import { expect, test } from 'vitest'
import { decodeScenePacket } from './scene-packet'
import { emptyFrame, frameValue } from './frame-wire.test-helper'

test('version 2 inline curve words expand to the same f32 values', () => {
  const base = emptyFrame(4)
  const header = new DataView(base.buffer, base.byteOffset, base.byteLength)
  const start = Math.ceil((24 + header.getUint32(8, true)) / 4) * 4
  const payload = header.getUint32(20, true)
  const inline = new Uint8Array(4)
  const inlineView = new DataView(inline.buffer)
  inlineView.setUint16(0, 7, true)
  inlineView.setUint16(2, 65535, true)
  const packed = new Uint8Array(start + inline.byteLength + payload)
  packed.set(base.subarray(0, start))
  packed.set(inline, start)
  packed.set(base.subarray(start), start + inline.byteLength)
  const view = new DataView(packed.buffer)
  view.setUint32(4, 2, true)
  view.setUint32(16, 2, true)
  const scene = decodeScenePacket(packed)
  const curves = scene.curves
  if (!(curves instanceof Float32Array)) throw Error('expected expanded inline curves')
  expect(scene.width).toBe(4)
  expect(Array.from(curves)).toEqual([7, 65535])
  expect(curves.byteLength).toBe(8)
})

function lanePlane(words: number[]) {
  const bytes = new Uint8Array(words.length * 2)
  const view = new DataView(bytes.buffer)
  words.forEach((word, index) => view.setUint16(index * 2, word, true))
  const groups = Math.floor(words.length / 12)
  const laned = new Uint16Array(words.length)
  for (let index = 0; index < groups * 12; index++) {
    const lane = index % 12
    const group = Math.floor(index / 12)
    laned[lane * groups + group] = view.getUint16(index * 2, true)
  }
  for (let tail = 0; tail < words.length % 12; tail++) {
    const index = groups * 12 + tail
    laned[index] = view.getUint16(index * 2, true)
  }
  const out = new Uint8Array(bytes.byteLength)
  const packed = new DataView(out.buffer)
  for (let index = 0; index < laned.length; index++) {
    out[index] = laned[index] & 255
    out[laned.length + index] = laned[index] >> 8
  }
  return { bytes: out, view: packed }
}

test('version 3 lane directories expand to the original inline words', () => {
  const words = Array.from({ length: 26 }, (_, index) => (index * 17 + 9) & 65535)
  const planed = lanePlane(words)
  const base = emptyFrame(4)
  const header = new DataView(base.buffer, base.byteOffset, base.byteLength)
  const start = Math.ceil((24 + header.getUint32(8, true)) / 4) * 4
  const payload = header.getUint32(20, true)
  const inline = planed.bytes
  const directory = new Uint8Array(12)
  const directoryView = new DataView(directory.buffer)
  directoryView.setUint32(0, 1, true)
  directoryView.setUint32(4, 0, true)
  directoryView.setUint32(8, words.length, true)
  const packed = new Uint8Array(start + inline.byteLength + directory.byteLength + payload)
  packed.set(base.subarray(0, start))
  packed.set(inline, start)
  packed.set(directory, start + inline.byteLength)
  packed.set(base.subarray(start), start + inline.byteLength + directory.byteLength)
  const view = new DataView(packed.buffer)
  view.setUint32(4, 3, true)
  view.setUint32(16, words.length, true)
  const scene = decodeScenePacket(packed)
  const curves = scene.curves
  if (!(curves instanceof Float32Array)) throw Error('expected expanded inline curves')
  expect(Array.from(curves)).toEqual(words)
})

test('an FGCU curve resource expands before the arena length check', () => {
  const words = [0, 1, 65535]
  const body = new Uint8Array(12 + words.length * 2 + 2)
  body.set([0x46, 0x47, 0x43, 0x55])
  const bodyView = new DataView(body.buffer)
  bodyView.setUint32(4, 1, true)
  bodyView.setUint32(8, words.length, true)
  words.forEach((word, index) => bodyView.setUint16(12 + index * 2, word, true))
  const metadata = frameValue({
    version: 8, roots: [], nodes: {}, resourceScope: 'packed', frameSequence: 1,
    nodeResources: [], scenePlan: 1, width: 3,
    curveResources: { words: words.length, ids: [2] },
  })
  const plan = frameValue({ version: 1, nodes: [], roots: [], parents: [], rootFor: [], unknownEffectSubtrees: [], imageUses: [], features: 0 })
  const start = Math.ceil((24 + metadata.length) / 4) * 4
  const resources = 9 + plan.length + 9 + body.length
  const bytes = new Uint8Array(start + resources)
  const view = new DataView(bytes.buffer)
  ;[0x43534746, 1, metadata.length, 0, 0, resources].forEach((value, index) => view.setUint32(index * 4, value, true))
  bytes.set(metadata, 24)
  view.setUint32(start, 1, true)
  bytes[start + 4] = 3
  view.setUint32(start + 5, plan.length, true)
  bytes.set(plan, start + 9)
  const curveAt = start + 9 + plan.length
  view.setUint32(curveAt, 2, true)
  bytes[curveAt + 4] = 4
  view.setUint32(curveAt + 5, body.length, true)
  bytes.set(body, curveAt + 9)
  const scene = decodeScenePacket(bytes)
  const curves = scene.curves
  if (!(curves instanceof Float32Array)) throw Error('expected expanded curve resource')
  expect(Array.from(curves)).toEqual(words)
  expect(curves.byteLength).toBe(words.length * 4)
})
