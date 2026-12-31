import { expect, test } from 'vitest'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { blank, node, paint } from '../../model'
import { decodeScenePacket, expandPackedU16Curves, expandU16Curves, restoreLaneRanges } from './scene-packet'
import { FrameResources, equalBytes, frameResource, identicalResource } from './frame-resources'
import { decodeFrameValue, utf8FatalDecoder } from './frame-wire'
import { frameValue, measureWeakRefs } from './frame-wire.test-helper'
import { inflateScenePacket } from './lz4-block.mjs'

function legacyExpandU16Curves(bytes: Uint8Array, offset: number, words: number) {
  if (offset < 0 || words < 0 || offset + words * 2 > bytes.byteLength) throw Error('Truncated packed curves')
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, words * 2)
  const out = new Float32Array(words)
  for (let i = 0; i < words; i++) out[i] = view.getUint16(i * 2, true)
  return out
}

function legacyUnlaneUnplane(bytes: Uint8Array) {
  if (bytes.byteLength % 2 !== 0) throw Error('Invalid packed curve lane')
  const words = bytes.byteLength / 2
  const laned = new Uint16Array(words)
  for (let index = 0; index < words; index++) laned[index] = bytes[index] | (bytes[words + index] << 8)
  const out = new Uint8Array(bytes.byteLength)
  const view = new DataView(out.buffer)
  const groups = Math.floor(words / 12)
  for (let index = 0; index < groups * 12; index++) {
    const lane = index % 12
    const group = Math.floor(index / 12)
    view.setUint16(index * 2, laned[lane * groups + group], true)
  }
  for (let tail = 0; tail < words % 12; tail++) {
    const index = groups * 12 + tail
    view.setUint16(index * 2, laned[index], true)
  }
  return out
}

function legacyRestoreLaneRanges(bytes: Uint8Array, ranges: ReadonlyArray<readonly [number, number]>) {
  if (!ranges.length) return bytes
  const out = bytes.slice()
  const saved = bytes.slice()
  let next = 0
  for (const [start, len] of ranges) {
    const end = start + len
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(len) || start < next || len <= 0 || end * 2 > saved.byteLength)
      throw Error('Invalid packed curve lane')
    out.set(legacyUnlaneUnplane(saved.subarray(start * 2, end * 2)), start * 2)
    next = end
  }
  return out
}

function lanePlaneWords(words: Uint16Array): Uint8Array {
  const count = words.length
  const groups = Math.floor(count / 12)
  const laned = new Uint16Array(count)
  for (let index = 0; index < groups * 12; index++) {
    const lane = index % 12
    const group = Math.floor(index / 12)
    laned[lane * groups + group] = words[index]
  }
  for (let tail = 0; tail < count % 12; tail++) {
    const index = groups * 12 + tail
    laned[index] = words[index]
  }
  const out = new Uint8Array(count * 2)
  for (let i = 0; i < count; i++) {
    out[i] = laned[i] & 0xff
    out[count + i] = laned[i] >>> 8
  }
  return out
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

test('equalBytes matches byte-by-byte equality across all alignments, sizes, and IEEE float bit patterns', () => {
  const sizes = [0, 1, 2, 3, 4, 5, 7, 8, 15, 16, 17, 31, 32, 33, 63, 64, 515]
  for (const len of sizes) {
    const rawA = new Uint8Array(len + 8)
    const rawB = new Uint8Array(len + 8)
    for (let offsetA = 0; offsetA < 4; offsetA++) {
      for (let offsetB = 0; offsetB < 4; offsetB++) {
        for (let i = 0; i < len; i++) {
          const byte = (i * 131 + 17) & 0xff
          rawA[offsetA + i] = byte
          rawB[offsetB + i] = byte
        }
        // Plant IEEE NaN (0x7fc00001) and -0.0 (0x80000000) bit patterns to ensure integer word compare
        if (len >= 8) {
          const nanAndNegZero = [0x01, 0x00, 0xc0, 0x7f, 0x00, 0x00, 0x00, 0x80]
          for (let k = 0; k < 8; k++) {
            rawA[offsetA + k] = nanAndNegZero[k]
            rawB[offsetB + k] = nanAndNegZero[k]
          }
        }
        const a = rawA.subarray(offsetA, offsetA + len)
        const b = rawB.subarray(offsetB, offsetB + len)
        expect(equalBytes(a, a)).toBe(true)
        expect(equalBytes(a, b)).toBe(true)
        if (len > 0) {
          expect(equalBytes(a, b.subarray(0, len - 1))).toBe(false)
          for (const pos of new Set([0, Math.min(3, len - 1), Math.floor(len / 2), len - 1])) {
            b[pos] ^= 1
            expect(equalBytes(a, b)).toBe(false)
            b[pos] ^= 1
            expect(equalBytes(a, b)).toBe(true)
          }
        }
      }
    }
  }

  // Verify -0.0 vs +0.0 bytes are distinguished
  const negZero = new Uint8Array(16)
  const posZero = new Uint8Array(16)
  negZero[7] = 0x80
  expect(equalBytes(negZero, posZero)).toBe(false)
  expect(identicalResource(frameResource(1, 4, negZero), frameResource(2, 4, posZero))).toBe(false)
  expect(identicalResource(frameResource(1, 4, negZero), frameResource(2, 4, negZero.slice()))).toBe(true)

  // 4 MiB microbenchmark: aligned & unaligned vs closure `.every`
  const mib4 = 4 * 1024 * 1024
  const backingA = new Uint8Array(mib4 + 8)
  const backingB = new Uint8Array(mib4 + 8)
  const backingUnaligned = new Uint8Array(mib4 + 8)
  for (let i = 0; i < mib4; i++) {
    const v = (i * 73 + 29) & 0xff
    backingA[i] = v
    backingB[i] = v
    backingUnaligned[i + 1] = v
  }
  const alignedA = backingA.subarray(0, mib4)
  const alignedB = backingB.subarray(0, mib4)
  const unalignedB = backingUnaligned.subarray(1, mib4 + 1)

  // Warmup
  for (let i = 0; i < 3; i++) {
    expect(alignedA.every((v, idx) => v === alignedB[idx])).toBe(true)
    expect(equalBytes(alignedA, alignedB)).toBe(true)
    expect(equalBytes(alignedA, unalignedB)).toBe(true)
  }
  const legacySamples: number[] = []
  const fastAlignedSamples: number[] = []
  const fastUnalignedSamples: number[] = []
  for (let i = 0; i < 7; i++) {
    let t0 = performance.now()
    expect(alignedA.every((v, idx) => v === alignedB[idx])).toBe(true)
    legacySamples.push(performance.now() - t0)

    t0 = performance.now()
    expect(equalBytes(alignedA, alignedB)).toBe(true)
    fastAlignedSamples.push(performance.now() - t0)

    t0 = performance.now()
    expect(equalBytes(alignedA, unalignedB)).toBe(true)
    fastUnalignedSamples.push(performance.now() - t0)
  }
  console.info(
    `[FGSC bench] 4 MiB equalBytes: legacy .every=${median(legacySamples).toFixed(3)}ms, equalBytes(aligned)=${median(fastAlignedSamples).toFixed(3)}ms, equalBytes(unaligned)=${median(fastUnalignedSamples).toFixed(3)}ms`,
  )
})

test('expandU16Curves and restoreLaneRanges match scalar DataView reference across alignments and 1M curve words', () => {
  for (const wordCount of [0, 1, 5, 11, 12, 13, 25, 37, 149]) {
    const expected = new Uint16Array(wordCount)
    for (let i = 0; i < wordCount; i++) expected[i] = (i * 257 + 19) & 0xffff
    const raw = new Uint8Array(wordCount * 2 + 8)
    for (const byteOffset of [0, 1, 2, 3]) {
      const view = new DataView(raw.buffer, byteOffset, wordCount * 2)
      for (let i = 0; i < wordCount; i++) view.setUint16(i * 2, expected[i], true)
      const slice = raw.subarray(byteOffset, byteOffset + wordCount * 2)
      const actual = expandU16Curves(slice, 0, wordCount)
      const reference = legacyExpandU16Curves(slice, 0, wordCount)
      expect(new Uint32Array(actual.buffer)).toEqual(new Uint32Array(reference.buffer))

      const inplace = new Float32Array(wordCount + 2)
      expandU16Curves(raw, byteOffset, wordCount, inplace.subarray(1, 1 + wordCount))
      expect(Array.from(inplace.subarray(1, 1 + wordCount))).toEqual(Array.from(reference))
    }

    if (wordCount >= 14) {
      const r1Len = Math.min(wordCount - 2, 13)
      const fullPayload = new Uint8Array(wordCount * 2 + 4)
      for (const pad of [0, 1]) {
        const sub = fullPayload.subarray(pad, pad + wordCount * 2)
        const subView = new DataView(sub.buffer, sub.byteOffset, sub.byteLength)
        for (let i = 0; i < wordCount; i++) subView.setUint16(i * 2, expected[i], true)
        sub.set(lanePlaneWords(expected.subarray(1, 1 + r1Len)), 2)
        const snapshot = sub.slice()
        const ranges: Array<[number, number]> = [[1, r1Len]]
        const actualBytes = restoreLaneRanges(sub, ranges)
        const refBytes = legacyRestoreLaneRanges(sub, ranges)
        expect(sub).toEqual(snapshot) // Input bytes must remain untouched
        expect(actualBytes).toEqual(refBytes)
        expect(Array.from(expandU16Curves(actualBytes, 0, wordCount))).toEqual(Array.from(expected))
      }
    }
  }

  expect(() => expandU16Curves(new Uint8Array(4), -1, 1)).toThrow('Truncated packed curves')
  expect(() => expandU16Curves(new Uint8Array(4), 0, 3)).toThrow('Truncated packed curves')
  expect(() => expandU16Curves(new Uint8Array(4), 0, 2, new Float32Array(1))).toThrow('Truncated packed curves')
  expect(() => restoreLaneRanges(new Uint8Array(8), [[2, 1], [1, 1]])).toThrow('Invalid packed curve lane')
  expect(() => restoreLaneRanges(new Uint8Array(8), [[0, 0]])).toThrow('Invalid packed curve lane')
  expect(() => restoreLaneRanges(new Uint8Array(8), [[0, 5]])).toThrow('Invalid packed curve lane')

  // 1,000,000 curve words microbenchmark: restoreLaneRanges + expandU16Curves
  const millionWords = 1_000_000
  const sourceWords = new Uint16Array(millionWords)
  for (let i = 0; i < millionWords; i++) sourceWords[i] = (i * 41 + (i >>> 7)) & 0xffff
  const packedMillion = new Uint8Array(millionWords * 2)
  const laneRanges: Array<[number, number]> = [
    [0, 300_005],
    [310_000, 340_007],
    [660_000, 339_995],
  ]
  const packedView = new DataView(packedMillion.buffer)
  for (let i = 0; i < millionWords; i++) packedView.setUint16(i * 2, sourceWords[i], true)
  for (const [start, len] of laneRanges) {
    packedMillion.set(lanePlaneWords(sourceWords.subarray(start, start + len)), start * 2)
  }

  // Warmup and exact verification
  let refOut!: Float32Array
  let optOut!: Float32Array
  let fusedOut!: Float32Array
  const reusableFused = new Float32Array(millionWords)
  for (let i = 0; i < 2; i++) {
    refOut = legacyExpandU16Curves(legacyRestoreLaneRanges(packedMillion, laneRanges), 0, millionWords)
    optOut = expandU16Curves(restoreLaneRanges(packedMillion, laneRanges), 0, millionWords)
    fusedOut = expandPackedU16Curves(packedMillion, 0, millionWords, laneRanges)
  }
  expect(equalBytes(new Uint8Array(optOut.buffer), new Uint8Array(refOut.buffer))).toBe(true)
  expect(equalBytes(new Uint8Array(fusedOut.buffer), new Uint8Array(refOut.buffer))).toBe(true)

  const legacyCurveSamples: number[] = []
  const optCurveSamples: number[] = []
  const fusedInplaceSamples: number[] = []
  for (let i = 0; i < 7; i++) {
    let t0 = performance.now()
    legacyExpandU16Curves(legacyRestoreLaneRanges(packedMillion, laneRanges), 0, millionWords)
    legacyCurveSamples.push(performance.now() - t0)

    t0 = performance.now()
    expandPackedU16Curves(packedMillion, 0, millionWords, laneRanges)
    optCurveSamples.push(performance.now() - t0)

    t0 = performance.now()
    expandPackedU16Curves(packedMillion, 0, millionWords, laneRanges, reusableFused)
    fusedInplaceSamples.push(performance.now() - t0)
  }
  expect(equalBytes(new Uint8Array(reusableFused.buffer), new Uint8Array(refOut.buffer))).toBe(true)
  console.info(
    `[FGSC bench] 1M curve words decode: legacy=${median(legacyCurveSamples).toFixed(2)}ms, fusedAlloc=${median(optCurveSamples).toFixed(2)}ms, fusedIntoGeometry=${median(fusedInplaceSamples).toFixed(2)}ms`,
  )
})

test('short LZ4 matches preserve each byte at every overlap and word alignment', () => {
  const tail = [0, 127, 128, 254, 255]
  for (let alignment = 0; alignment < 4; alignment++) {
    const seed = Array.from({ length: 36 + alignment }, (_, i) => (i * 73 + 11) & 255)
    for (let offset = 1; offset <= seed.length; offset++) {
      for (let length = 4; length <= 33; length++) {
        const expected = [...seed]
        for (let i = 0; i < length; i++) expected.push(expected[expected.length - offset])
        expected.push(...tail)
        const block = [0xf0 | Math.min(15, length - 4), seed.length - 15, ...seed, offset, 0,
          ...(length >= 19 ? [length - 19] : []), tail.length << 4, ...tail]
        const backing = new Uint8Array(alignment + 12 + block.length)
        const wire = backing.subarray(alignment)
        wire.set([0x46, 0x47, 0x53, 0x5a, 1])
        new DataView(wire.buffer, wire.byteOffset).setUint32(8, expected.length, true)
        wire.set(block, 12)
        expect(equalBytes(inflateScenePacket(wire), Uint8Array.from(expected))).toBe(true)
      }
    }
  }
})

test('shared fatal UTF-8 decoder rejects malformed sequences and recovers cleanly on subsequent decodes', () => {
  const invalidPayloads = [
    new Uint8Array([0xff]),
    new Uint8Array([0xe2, 0x82]),
    new Uint8Array([0xc0, 0xaf]),
    new Uint8Array([0xed, 0xa0, 0x80]),
  ]
  for (const bad of invalidPayloads) {
    const wire = new Uint8Array(5 + bad.length)
    wire[0] = 6
    new DataView(wire.buffer).setUint32(1, bad.length, true)
    wire.set(bad, 5)
    expect(() => decodeFrameValue(wire)).toThrow()
    expect(() => frameResource(1, 1, bad)).toThrow()
    // Immediate recovery check on shared utf8FatalDecoder
    expect(utf8FatalDecoder.decode(new TextEncoder().encode('恢复正常-😀'))).toBe('恢复正常-😀')
    expect(decodeFrameValue(frameValue({ ok: '原样\n"\\😀', count: 42 }))).toEqual({ ok: '原样\n"\\😀', count: 42 })
  }
  expect(inflateScenePacket(new Uint8Array([0x46, 0x47, 0x53, 0x43, 1, 0, 0, 0])).length).toBe(8)
})

const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAD0lEQVR4AQEEAPv/AFsYgwHIAPcpj2vxAAAAAElFTkSuQmCC'

test('decodeScenePacket shares one image table reference on cold frames, reuses both node kinds and preserves hostile __proto__ node bindings safely', () => {
  const doc = blank()
  const a = node('rectangle', 0, 0, 40, 30)
  const b = node('ellipse', 50, 10, 28, 28)
  const c = node('rectangle', 0, 50, 40, 30)
  const d = node('ellipse', 50, 60, 28, 28)
  for (const shape of [c, d]) shape.fills = [{ ...paint('#ffffff'), kind: 'image', image: png }]
  for (const shape of [a, b, c, d]) doc.nodes[shape.id] = shape
  doc.pages[0].children = [a.id, b.id, c.id, d.id]

  const engine = new VectorEngine()
  engine.load_document(JSON.stringify(doc))
  engine.bind_frame_scene_scope('weakref-check')
  const store = new FrameResources()
  const options = { pageId: doc.pages[0].id, width: 128, height: 128, view: { x: 0, y: 0, zoom: 1 }, rasterProfile: 'figmaSubpixel' }

  try {
    const lease1 = store.capture()
    const pkt1 = engine.compile_gpu_packet(JSON.stringify({ ...options, frameResources: lease1.acknowledgement }))
    const { result: scene1, count: cold } = measureWeakRefs(() => decodeScenePacket(pkt1, store, lease1))
    lease1.release()
    expect(cold).toBe(1)

    const lease2 = store.capture()
    const cached = [...lease2.entries.values()].filter(entry => entry.kind === 2 && entry.materializedNodes)
    expect(cached.map(entry => entry.value.node.id).sort()).toEqual([c.id, d.id].sort())
    // Change camera slightly so packet bytes are new while node resources hit the acknowledged store
    const pkt2 = engine.compile_gpu_packet(
      JSON.stringify({ ...options, width: 132, frameResources: lease2.acknowledgement }),
    )
    const { result: scene2, count: warm } = measureWeakRefs(() => decodeScenePacket(pkt2, store, lease2))
    lease2.release()
    expect(warm).toBe(0)
    expect(scene2.nodes[a.id]).toBe(scene1.nodes[a.id])
    expect(scene2.nodes[b.id]).toBe(scene1.nodes[b.id])
    for (const shape of [c, d]) {
      expect(scene2.nodes[shape.id]).toBe(scene1.nodes[shape.id])
      expect(scene2.nodes[shape.id].fills[0].image).toBe(png)
    }
  } finally {
    engine.free()
  }

  // Verify `__proto__` node ID does not mutate Object.prototype while normal IDs remain enumerable own properties
  const protoNode = {
    id: '__proto__',
    opaqueCoverage: false,
    passthrough: false,
    backdropBox: [0, 0, 10, 10],
    rect: { x: 0, y: 0, w: 10, h: 10 },
    matrix: [1, 0, 0, 1, 0, 0],
    inverse: [1, 0, 0, 1, 0, 0],
    size: [10, 10],
    fill: { first: 0, count: 0, sampleCount: 1 },
    fills: [],
    strokes: [],
    children: [],
    opacity: 1,
    blend: 'normal',
    clip: false,
    mask: false,
  }
  const nodeBytes = frameValue({ node: protoNode, sourceIdentity: 1 })
  const planBytes = frameValue({
    version: 1,
    nodes: ['__proto__'],
    roots: ['__proto__'],
    parents: [],
    rootFor: [['__proto__', '__proto__']],
    unknownEffectSubtrees: [],
    imageUses: [],
    features: 0,
  })
  const metadata = frameValue({
    version: 8,
    roots: ['__proto__'],
    resourceScope: 'proto-scope',
    frameSequence: 1,
    nodeResources: [['__proto__', 1]],
    scenePlan: 2,
    width: 16,
    height: 16,
  })
  const start = Math.ceil((24 + metadata.length) / 4) * 4
  const payloadLen = 9 + nodeBytes.length + 9 + planBytes.length
  const packet = new Uint8Array(start + payloadLen)
  const header = new DataView(packet.buffer)
  ;[0x43534746, 1, metadata.length, 0, 0, payloadLen].forEach((v, i) => header.setUint32(i * 4, v, true))
  packet.set(metadata, 24)
  let ptr = start
  header.setUint32(ptr, 1, true)
  packet[ptr + 4] = 2
  header.setUint32(ptr + 5, nodeBytes.length, true)
  packet.set(nodeBytes, ptr + 9)
  ptr += 9 + nodeBytes.length
  header.setUint32(ptr, 2, true)
  packet[ptr + 4] = 3
  header.setUint32(ptr + 5, planBytes.length, true)
  packet.set(planBytes, ptr + 9)

  const decodedProto = decodeScenePacket(packet)
  expect(Object.getPrototypeOf(decodedProto.nodes)).toBe(Object.prototype)
  expect(Object.hasOwn(decodedProto.nodes, '__proto__')).toBe(true)
  expect(decodedProto.nodes['__proto__'].id).toBe('__proto__')
  expect(Object.isFrozen(decodedProto.nodes)).toBe(true)
  expect(({} as Record<string, unknown>).id).toBeUndefined()
})

test('5000-node WASM FGSC encode and decode preserves exact JSON oracle and measures throughput', () => {
  const doc = blank()
  const rootIds: string[] = []
  for (let b = 0; b < 25; b++) {
    const board = node('frame', (b % 5) * 600, Math.floor(b / 5) * 260, 580, 240)
    board.clip = true
    const children: string[] = []
    for (let i = 0; i < 200; i++) {
      const shape = node(i % 3 === 0 ? 'ellipse' : 'rectangle', (i % 20) * 28, Math.floor(i / 20) * 22, 24, 18)
      shape.fills =
        i % 50 === 0 ? [{ ...paint('#ffffff'), kind: 'image' as const, image: png }] : [paint('#2b59c3')]
      children.push(shape.id)
      doc.nodes[shape.id] = shape
    }
    board.children = children
    doc.nodes[board.id] = board
    rootIds.push(board.id)
  }
  doc.pages[0].children = rootIds

  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    engine.bind_frame_scene_scope('wasm-5000')
    const baseOptions = {
      pageId: doc.pages[0].id,
      width: 1280,
      height: 800,
      view: { x: 0.25, y: -0.125, zoom: 0.4 },
      rasterProfile: 'figmaSubpixel',
    }

    const oracle = JSON.parse(engine.compile_gpu(JSON.stringify(baseOptions)))
    const store = new FrameResources()

    const leaseCold = store.capture()
    const tCold0 = performance.now()
    const coldPacket = engine.compile_gpu_packet(
      JSON.stringify({ ...baseOptions, frameResources: { ...leaseCold.acknowledgement, curveU16: true, sceneLz4: true } }),
    )
    const tColdEncode = performance.now() - tCold0
    const tColdDec0 = performance.now()
    const coldScene = decodeScenePacket(coldPacket, store, leaseCold)
    const tColdDecode = performance.now() - tColdDec0
    leaseCold.release()

    expect(Object.keys(coldScene.nodes).length).toBe(5025)
    expect({ ...coldScene, vertices: [], curves: [] }).toEqual({ ...oracle, vertices: [], curves: [] })
    if (!(coldScene.vertices instanceof Float32Array) || !(coldScene.curves instanceof Float32Array))
      throw Error('Expected typed geometry arrays')
    expect(new Uint32Array(coldScene.vertices.buffer, coldScene.vertices.byteOffset, coldScene.vertices.length)).toEqual(
      new Uint32Array(new Float32Array(oracle.vertices).buffer),
    )
    expect(new Uint32Array(coldScene.curves.buffer, coldScene.curves.byteOffset, coldScene.curves.length)).toEqual(
      new Uint32Array(new Float32Array(oracle.curves).buffer),
    )

    // Measure warm acknowledged frames where all 5025 node resources hit the acknowledged store
    const warmEncodeSamples: number[] = []
    const warmDecodeSamples: number[] = []
    let warmBytes = 0
    for (let step = 1; step <= 7; step++) {
      const lease = store.capture()
      const req = JSON.stringify({
        ...baseOptions,
        width: 1280 + step * 4,
        frameResources: { ...lease.acknowledgement, curveU16: true, sceneLz4: true },
      })
      const t0 = performance.now()
      const pkt = engine.compile_gpu_packet(req)
      warmEncodeSamples.push(performance.now() - t0)
      warmBytes = pkt.byteLength

      const t1 = performance.now()
      const scene = decodeScenePacket(pkt, store, lease)
      warmDecodeSamples.push(performance.now() - t1)
      lease.release()
      expect(Object.keys(scene.nodes).length).toBe(5025)
    }
    console.info(
      `[FGSC bench] 5025-node WASM+JS: cold encode=${tColdEncode.toFixed(2)}ms (${coldPacket.byteLength}B) decode=${tColdDecode.toFixed(2)}ms; warm-ack encode=${median(warmEncodeSamples).toFixed(2)}ms (${warmBytes}B) decode=${median(warmDecodeSamples).toFixed(2)}ms`,
    )
  } finally {
    engine.free()
  }
})
