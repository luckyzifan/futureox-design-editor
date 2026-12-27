import test from 'node:test'
import assert from 'node:assert/strict'
import * as zlib from 'node:zlib'
import { decodeRgbaPng, encodeRgbaPng, validPngHeader } from '../src/figma-png-codec.mjs'
import { readSketchLayerTree, readSketchLibraries } from '../src/sketch-layer-tree.mjs'

function makeChunk(type, data) {
  const tag = Buffer.from(type, 'latin1')
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  tag.copy(out, 4)
  data.copy(out, 8)
  out.writeUInt32BE(zlib.crc32(data, zlib.crc32(tag)) >>> 0, 8 + data.length)
  return out
}

function makePng(ihdrBytes, extraChunks) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([sig, makeChunk('IHDR', ihdrBytes), ...extraChunks, makeChunk('IEND', Buffer.alloc(0))])
}

function ihdr(width, height, bitDepth, colorType) {
  const buf = Buffer.alloc(13)
  buf.writeUInt32BE(width, 0)
  buf.writeUInt32BE(height, 4)
  buf[8] = bitDepth
  buf[9] = colorType
  return buf
}

function makeOperation(reply) {
  return {
    target: { documentId: 'doc-1', session: 1 },
    callTool: async () => reply,
  }
}

test('#8183 sketch-layer-tree: rejects duplicate page IDs, sanitizes grid tracks/padding/instance refs, deduplicates library components, rejects control chars, and preserves document_mismatch', async () => {
  // 1. Duplicate page.id rejected fail-closed.
  const dupPageOp = makeOperation({
    ok: true,
    documentId: 'doc-1',
    session: 1,
    revision: 1,
    result: {
      id: 'doc-1',
      name: 'Dup',
      nodeCount: 0,
      pages: [
        { id: 'p1', name: 'Page 1', children: [] },
        { id: 'p1', name: 'Page 1 Clone', children: [] },
      ],
      nodes: {},
    },
  })
  const dupRes = await readSketchLayerTree(dupPageOp, {}, {}, undefined, true)
  assert.equal(dupRes.ok, false)
  assert.equal(dupRes.error.code, 'invalid_document_snapshot')

  // 2. Malformed grid tracks, padding, and instance refs are not serialized verbatim.
  const malformedOp = makeOperation({
    ok: true,
    documentId: 'doc-1',
    session: 1,
    revision: 2,
    result: {
      id: 'doc-1',
      name: 'Malformed',
      nodeCount: 2,
      pages: [{ id: 'p1', name: 'Page 1', children: ['n1', 'n2'] }],
      nodes: {
        n1: {
          id: 'n1',
          kind: 'frame',
          name: 'GridBox',
          transform: [1, 0, 0, 1, 0, 0],
          width: 100,
          height: 100,
          children: [],
          instance: { componentId: { evil: true }, overrides: {} },
          layout: {
            mode: 'grid',
            gridColumns: [
              { mode: 'flex', value: -2 },
              { mode: 'fixed', value: -50 },
              { mode: 'fixed', value: 120 },
            ],
            padding: [Number.NaN, { bad: 1 }],
          },
        },
        n2: {
          id: 'n2',
          kind: 'rectangle',
          name: 'Child',
          transform: [1, 0, 0, 1, 0, 0],
          width: 20,
          height: 20,
          children: [],
          instanceOrigin: { owner: undefined },
        },
      },
    },
  })
  const treeRes = await readSketchLayerTree(malformedOp, {}, {}, undefined, true)
  assert.equal(treeRes.ok, true)
  const text = treeRes.result.text
  assert.equal(text.includes('-2fr'), false, text)
  assert.equal(text.includes('-50px'), false, text)
  assert.equal(text.includes('120px'), true, text)
  assert.equal(text.includes('NaN'), false, text)
  assert.equal(text.includes('[object Object]'), false, text)
  assert.equal(text.includes('inherited-instance=undefined'), false, text)

  // 3. readSketchLibraries deduplicates componentIds and rejects control chars in library names.
  const libDedupOp = makeOperation({
    ok: true,
    documentId: 'doc-1',
    session: 1,
    revision: 3,
    result: {
      id: 'doc-1',
      name: 'Libs',
      pages: [{ id: 'p1', name: 'Page 1', children: [] }],
      nodes: {},
      designSystem: {
        libraries: {
          lib1: { id: 'lib1', name: 'UI Kit', componentIds: ['c1', 'c1', 'c1', 'c2'] },
        },
      },
    },
  })
  const libRes = await readSketchLibraries(libDedupOp, {}, {}, undefined, true)
  assert.equal(libRes.ok, true)
  assert.equal(libRes.result.libraries[0].componentCount, 2)

  const libCtrlOp = makeOperation({
    ok: true,
    documentId: 'doc-1',
    session: 1,
    revision: 4,
    result: {
      id: 'doc-1',
      name: 'Libs',
      pages: [{ id: 'p1', name: 'Page 1', children: [] }],
      nodes: {},
      designSystem: {
        libraries: {
          lib1: { id: 'lib1', name: 'Lib\nWith\u0000Control', componentIds: [] },
        },
      },
    },
  })
  const ctrlRes = await readSketchLibraries(libCtrlOp, {}, {}, undefined, true)
  assert.equal(ctrlRes.ok, false)
  assert.equal(ctrlRes.error.code, 'invalid_document_snapshot')

  // 4. readDocument preserves document_mismatch instead of collapsing to document_unavailable.
  const mismatchOp = makeOperation({
    ok: false,
    error: { code: 'document_mismatch', message: 'wrong document' },
  })
  const mismatchRes = await readSketchLayerTree(mismatchOp, {}, {}, undefined, true)
  assert.equal(mismatchRes.ok, false)
  assert.equal(mismatchRes.error.code, 'document_mismatch')
})

test('#8183 figma-png-codec: rejects empty IDAT, missing/invalid/misplaced PLTE, and accepts Uint8Array consistently', () => {
  // 1. 0-byte empty IDAT rejected by both validPngHeader and decodeRgbaPng.
  const emptyIdatPng = makePng(ihdr(1, 1, 8, 6), [makeChunk('IDAT', Buffer.alloc(0))])
  assert.equal(validPngHeader(emptyIdatPng), false)
  assert.throws(() => decodeRgbaPng(emptyIdatPng), /Incomplete PNG image data/)

  // 2. Indexed color (colorType = 3) without PLTE rejected.
  const validDeflate = zlib.deflateSync(Buffer.of(0, 0))
  const missingPltePng = makePng(ihdr(1, 1, 8, 3), [makeChunk('IDAT', validDeflate)])
  assert.equal(validPngHeader(missingPltePng), false)

  // Valid indexed color PNG WITH PLTE before IDAT passes validPngHeader.
  const validIndexedPng = makePng(ihdr(1, 1, 8, 3), [
    makeChunk('PLTE', Buffer.of(255, 0, 0)),
    makeChunk('IDAT', validDeflate),
  ])
  assert.equal(validPngHeader(validIndexedPng), true)

  // 3. Invalid PLTE length (1 byte), duplicate PLTE, PLTE after IDAT, and PLTE on grayscale rejected by both.
  const rgbaDeflate = zlib.deflateSync(Buffer.of(0, 10, 20, 30, 255))
  const badPlteLen = makePng(ihdr(1, 1, 8, 6), [
    makeChunk('PLTE', Buffer.of(1)),
    makeChunk('IDAT', rgbaDeflate),
  ])
  assert.equal(validPngHeader(badPlteLen), false)
  assert.throws(() => decodeRgbaPng(badPlteLen), /PLTE/)

  const dupPlte = makePng(ihdr(1, 1, 8, 6), [
    makeChunk('PLTE', Buffer.of(1, 2, 3)),
    makeChunk('PLTE', Buffer.of(4, 5, 6)),
    makeChunk('IDAT', rgbaDeflate),
  ])
  assert.equal(validPngHeader(dupPlte), false)
  assert.throws(() => decodeRgbaPng(dupPlte), /Duplicate PNG PLTE/)

  const plteAfterIdat = makePng(ihdr(1, 1, 8, 6), [
    makeChunk('IDAT', rgbaDeflate),
    makeChunk('PLTE', Buffer.of(1, 2, 3)),
  ])
  assert.equal(validPngHeader(plteAfterIdat), false)
  assert.throws(() => decodeRgbaPng(plteAfterIdat), /precede IDAT/)

  const plteGrayscale = makePng(ihdr(1, 1, 8, 0), [
    makeChunk('PLTE', Buffer.of(1, 2, 3)),
    makeChunk('IDAT', validDeflate),
  ])
  assert.equal(validPngHeader(plteGrayscale), false)
  assert.throws(() => decodeRgbaPng(plteGrayscale), /grayscale/)

  // 4. Plain Uint8Array (not Buffer) accepted consistently across encode/validPngHeader/decode.
  const rawPixels = new Uint8Array([11, 22, 33, 255])
  const encoded = encodeRgbaPng(1, 1, rawPixels)
  const plainUint8 = new Uint8Array(encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength))
  assert.equal(Buffer.isBuffer(plainUint8), false)
  assert.equal(validPngHeader(plainUint8), true)
  const decoded = decodeRgbaPng(plainUint8)
  assert.equal(decoded.width, 1)
  assert.equal(decoded.height, 1)
  assert.deepEqual([...decoded.rgba], [11, 22, 33, 255])
})
