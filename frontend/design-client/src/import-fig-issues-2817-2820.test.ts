import { readFileSync } from 'node:fs'
import { deflateSync as nodeDeflateSync } from 'node:zlib'
import { describe, expect, test } from 'vitest'
import { compileSchema, decodeBinarySchema } from 'kiwi-schema'
import { deflateSync, inflateSync, strToU8 } from 'fflate'
import { decodeFig, figArchive, importFig } from './import-fig'
import { decompressFigZstd } from './import-fig-zstd'
import { preparedImportFormat } from './import-file-worker'
import { validateDocument, type DesignDocument } from './model'
import { prepareDocumentForEditing } from './kernel/picking'
import { validate_document_json, VectorEngine } from './generated/design-kernel/design_kernel'

const native = new Uint8Array(readFileSync(new URL(
  '../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig', import.meta.url,
)))
const nativeCanvas = figArchive(native)['canvas.fig']
const schemaLen = new DataView(nativeCanvas.buffer, nativeCanvas.byteOffset, nativeCanvas.byteLength).getUint32(12, true)
const schemaPart = nativeCanvas.slice(16, 16 + schemaLen)
const schemaBytes = inflateSync(schemaPart)
const schema = decodeBinarySchema(schemaBytes)
const encoder = compileSchema(schema)

const guid = (localID: number, sessionID = 1) => ({ sessionID, localID })

function buildCanvas(
  nodeChanges: Record<string, unknown>[],
  opts?: {
    header?: string
    blobs?: Uint8Array[]
    extraSegments?: Uint8Array[]
    compressData?: (raw: Uint8Array) => Uint8Array
    compressSchema?: (raw: Uint8Array) => Uint8Array
  },
): Uint8Array {
  const message = encoder.encodeMessage({
    blobs: (opts?.blobs ?? []).map(bytes => ({ bytes })),
    nodeChanges: [
      { guid: guid(1), type: 'DOCUMENT', name: 'Doc', documentColorProfile: 'SRGB' },
      { guid: guid(2), type: 'CANVAS', name: 'Page 1', parentIndex: { guid: guid(1), position: 'a' } },
      ...nodeChanges,
    ],
  })
  const seg0 = opts?.compressSchema ? opts.compressSchema(schemaBytes) : schemaPart
  const seg1 = opts?.compressData ? opts.compressData(message) : deflateSync(message)
  const parts = [seg0, seg1, ...(opts?.extraSegments ?? [])]
  const total = 12 + parts.reduce((sum, p) => sum + 4 + p.length, 0)
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  out.set(new TextEncoder().encode(opts?.header ?? 'fig-kiwi'), 0)
  view.setUint32(8, 106, true)
  let at = 12
  for (const part of parts) {
    view.setUint32(at, part.length, true)
    out.set(part, at + 4)
    at += 4 + part.length
  }
  return out
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function buildZip(
  entries: Array<{ name: string; data: Uint8Array; versionNeeded?: number; extra?: Uint8Array }>,
  prefix = new Uint8Array(0),
): Uint8Array {
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let localAt = 0
  let centralAt = 0
  for (const entry of entries) {
    const name = strToU8(entry.name)
    const extra = entry.extra ?? new Uint8Array(0)
    const crc = crc32(entry.data)
    const ver = entry.versionNeeded ?? 20
    const local = new Uint8Array(30 + name.length + extra.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, ver, true)
    lv.setUint16(6, 0x0800, true)
    lv.setUint16(8, 0, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, entry.data.length, true)
    lv.setUint32(22, entry.data.length, true)
    lv.setUint16(26, name.length, true)
    lv.setUint16(28, extra.length, true)
    local.set(name, 30)
    local.set(extra, 30 + name.length)
    const central = new Uint8Array(46 + name.length + extra.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, ver, true)
    cv.setUint16(6, ver, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, 0, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, entry.data.length, true)
    cv.setUint32(24, entry.data.length, true)
    cv.setUint16(28, name.length, true)
    cv.setUint16(30, extra.length, true)
    cv.setUint32(42, localAt, true)
    central.set(name, 46)
    central.set(extra, 46 + name.length)
    locals.push(local, entry.data)
    centrals.push(central)
    localAt += local.length + entry.data.length
    centralAt += central.length
  }
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralAt, true)
  ev.setUint32(16, localAt, true)
  const chunks = [prefix, ...locals, ...centrals, eocd]
  const total = chunks.reduce((s, c) => s + c.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) { out.set(c, at); at += c.length }
  return out
}

// Valid 1x1 red PNG, 1x1 red GIF89a, 1x1 red classic uncompressed RGB TIFF, and 1x1 16-bit PNG
const PNG_1X1_RED = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
))
const GIF_1X1_RED = Uint8Array.from(Buffer.from(
  'R0lGODlhAQABAPAAAP8AAP///yH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==',
  'base64',
))
function makeTiff1x1Red(): Uint8Array {
  // Minimal classic little-endian single-page 1x1 8-bit RGB TIFF (uncompressed)
  const buf = new Uint8Array(170)
  const v = new DataView(buf.buffer)
  buf.set([0x49, 0x49, 42, 0], 0)
  v.setUint32(4, 8, true) // IFD at offset 8
  const entries: Array<[number, number, number, number]> = [
    [256, 4, 1, 1],   // ImageWidth = 1
    [257, 4, 1, 1],   // ImageLength = 1
    [258, 3, 3, 150], // BitsPerSample = [8,8,8] at offset 150
    [259, 3, 1, 1],   // Compression = None
    [262, 3, 1, 2],   // Photometric = RGB
    [273, 4, 1, 160], // StripOffsets = 160
    [277, 3, 1, 3],   // SamplesPerPixel = 3
    [278, 4, 1, 1],   // RowsPerStrip = 1
    [279, 4, 1, 3],   // StripByteCounts = 3
  ]
  v.setUint16(8, entries.length, true)
  entries.forEach(([tag, type, count, val], i) => {
    const o = 10 + i * 12
    v.setUint16(o, tag, true)
    v.setUint16(o + 2, type, true)
    v.setUint32(o + 4, count, true)
    if (type === 3 && count === 1) v.setUint16(o + 8, val, true)
    else v.setUint32(o + 8, val, true)
  })
  v.setUint32(10 + entries.length * 12, 0, true) // next IFD = 0
  v.setUint16(150, 8, true); v.setUint16(152, 8, true); v.setUint16(154, 8, true)
  buf[160] = 255; buf[161] = 0; buf[162] = 0
  return buf
}
function makePng16Bit1x1(): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length)
    const v = new DataView(out.buffer)
    v.setUint32(0, data.length, false)
    out.set(strToU8(type), 4)
    out.set(data, 8)
    v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
    return out
  }
  const ihdr = new Uint8Array(13)
  const iv = new DataView(ihdr.buffer)
  iv.setUint32(0, 1, false); iv.setUint32(4, 1, false)
  ihdr[8] = 16; ihdr[9] = 6 // 16-bit RGBA
  const rawScanline = new Uint8Array([0, 0xff, 0xff, 0, 0, 0, 0, 0xff, 0xff])
  const idat = Uint8Array.from(nodeDeflateSync(rawScanline))
  const sig = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
  const parts = [sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))]
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

function renderWasmPixel(doc: DesignDocument, width: number, height: number, x: number, y: number): [number, number, number, number] {
  validateDocument(doc)
  const prepared = prepareDocumentForEditing(structuredClone(doc))
  const json = JSON.stringify(prepared)
  validate_document_json(json)
  const engine = new VectorEngine()
  try {
    engine.load_document(json)
    const rgba = engine.render_rgba(JSON.stringify({
      pageId: prepared.pages[0].id,
      width,
      height,
      view: { x: 0, y: 0, zoom: 1 },
      transparent: true,
      rasterProfile: 'figma',
    }))
    const idx = (y * width + x) * 4
    return [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]]
  } finally {
    engine.free()
  }
}

function encodeCommandsRect(x0: number, y0: number, x1: number, y1: number): Uint8Array {
  const bytes: number[] = []
  const pushF32 = (n: number) => {
    const b = new Uint8Array(4)
    new DataView(b.buffer).setFloat32(0, n, true)
    bytes.push(...b)
  }
  bytes.push(1); pushF32(x0); pushF32(y0)
  for (const [x, y] of [[x1, y0], [x1, y1], [x0, y1]]) { bytes.push(2); pushF32(x); pushF32(y) }
  bytes.push(0)
  return Uint8Array.from(bytes)
}

function zstdRawFrame(payload: Uint8Array): Uint8Array {
  // Valid uncompressed Zstd frame (single-segment, raw blocks <= 128 KiB each)
  const header = new Uint8Array(4 + 1 + 4)
  header.set([0x28, 0xb5, 0x2f, 0xfd, 0xa0], 0) // FCS=4 bytes, single segment
  new DataView(header.buffer).setUint32(5, payload.length, true)
  const chunks: Uint8Array[] = [header]
  const blockMax = 65536
  for (let i = 0; i < payload.length || i === 0; i += blockMax) {
    const end = Math.min(payload.length, i + blockMax)
    const slice = payload.subarray(i, end)
    const last = end >= payload.length ? 1 : 0
    const bh = last | (0 << 1) | (slice.length << 3)
    chunks.push(Uint8Array.of(bh & 0xff, (bh >>> 8) & 0xff, (bh >>> 16) & 0xff), slice)
    if (end >= payload.length) break
  }
  const total = chunks.reduce((s, c) => s + c.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) { out.set(c, at); at += c.length }
  return out
}

function zstdRleZeroFrame(size: number): Uint8Array {
  // Single Zstd frame with RLE blocks expanding 3 bytes per 64 KiB (>2000x ratio!)
  const header = new Uint8Array(9)
  header.set([0x28, 0xb5, 0x2f, 0xfd, 0xa0], 0)
  new DataView(header.buffer).setUint32(5, size, true)
  const chunks: Uint8Array[] = [header]
  let rem = size
  while (rem > 0) {
    const n = Math.min(rem, 65536)
    rem -= n
    const last = rem === 0 ? 1 : 0
    const bh = last | (1 << 1) | (n << 3) // type 1 = RLE
    chunks.push(Uint8Array.of(bh & 0xff, (bh >>> 8) & 0xff, (bh >>> 16) & 0xff, 0))
  }
  const total = chunks.reduce((s, c) => s + c.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) { out.set(c, at); at += c.length }
  return out
}

describe('Issue #2817: containers, Zstd/zlib, ZIP64/prefix/paths, fail-closed image validation, Kiwi UTF-8 & orphans', () => {
  test('admits official GIF89a & single-page TIFF and renders opaque pixels in WASM', () => {
    for (const [label, imgBytes] of [['gif', GIF_1X1_RED], ['tiff', makeTiff1x1Red()]] as const) {
      const canvas = buildCanvas([{
        guid: guid(3), type: 'RECTANGLE', name: label,
        parentIndex: { guid: guid(2), position: 'a' },
        size: { x: 16, y: 16 },
        fillPaints: [{ type: 'IMAGE', image: { hash: [0xaa, 0xbb] }, imageScaleMode: 'FILL' }],
      }])
      const zip = buildZip([
        { name: './Canvas.fig', data: canvas },
        { name: './images/AABB.PNG', data: imgBytes },
      ])
      const { document } = importFig(zip)
      expect(renderWasmPixel(document, 16, 16, 8, 8)).toEqual([255, 0, 0, 255])
    }
  })

  test('rejects unsafe image budgets and isolates unreadable assets without admitting their bytes (#3783)', () => {
    const hugeRaw = new Uint8Array(9_500_000) // >9 MiB raw -> >12.6 MiB base64 URI
    hugeRaw.set(PNG_1X1_RED, 0)
    const cases: Array<[string, Uint8Array]> = [
      ['16-bit sRGB PNG', makePng16Bit1x1()],
      ['>12 MiB encoded PNG', hugeRaw],
      ['fake RIFF AVI', strToU8('RIFF\x20\x00\x00\x00AVI LIST000000000000000000')],
      ['SVG bytes', strToU8('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
      ['corrupt PNG header', Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0)],
    ]
    for (const [label, bytes] of cases) {
      const canvas = buildCanvas([{
        guid: guid(3), type: 'RECTANGLE', name: label,
        parentIndex: { guid: guid(2), position: 'a' },
        size: { x: 16, y: 16 },
        fillPaints: [{ type: 'IMAGE', image: { hash: [0x11, 0x22] }, imageScaleMode: 'FILL' }],
      }])
      const zip = buildZip([{ name: 'canvas.fig', data: canvas }, { name: 'images/1122', data: bytes }])
      if (bytes === hugeRaw || label === '16-bit sRGB PNG') {
        expect(() => importFig(zip), `${label} must fail closed at import`).toThrow()
      } else {
        const { document, warnings } = importFig(zip)
        const layer = Object.values(document.nodes).find(node => node.name === label)!
        expect(layer.fills).toMatchObject([{ kind: 'solid', color: '#e5e7eb' }])
        expect(layer.fills[0]).not.toHaveProperty('image')
        expect(warnings.some(w => w.includes('无法解码') && w.includes('占位'))).toBe(true)
      }
    }
  })

  test('admits >200x Zstd stream, multi-frame + skippable Zstd, zlib chunk, 3-segment canvas, ZIP32 v45 + ZIP64 extra, 2100 entries, and 16-byte prefix', () => {
    // 1. High-ratio Zstd (>200x) via skippable + raw data frame + 3rd segment metadata
    const canvas = buildCanvas(
      [{ guid: guid(3), type: 'RECTANGLE', name: 'ZstdRect', parentIndex: { guid: guid(2), position: 'a' }, size: { x: 20, y: 20 } }],
      {
        extraSegments: [deflateSync(strToU8('trailing-segment-metadata'))],
        compressData: raw => {
          const skip = Uint8Array.of(0x50, 0x2a, 0x4d, 0x18, 2, 0, 0, 0, 0xde, 0xad)
          const half = Math.floor(raw.length / 2)
          const f1 = zstdRawFrame(raw.subarray(0, half))
          const f2 = zstdRawFrame(raw.subarray(half))
          const joined = new Uint8Array(skip.length + f1.length + f2.length)
          joined.set(skip, 0); joined.set(f1, skip.length); joined.set(f2, skip.length + f1.length)
          return joined
        },
      },
    )
    const { document: dZstd } = importFig(canvas)
    validateDocument(dZstd)
    expect(Object.values(dZstd.nodes).some(n => n.name === 'ZstdRect')).toBe(true)

    // 2. High-ratio (>200x) Zstd segment does not trip a hard 200x cutoff
    const hugeZeroZstd = zstdRleZeroFrame(100_000) // ~17 bytes -> 100,000 bytes (>5000x ratio)
    expect(hugeZeroZstd.length).toBeLessThan(100)
    expect(decompressFigZstd(hugeZeroZstd, 200_000).length).toBe(100_000)
    const canvasZlib = buildCanvas(
      [{ guid: guid(3), type: 'RECTANGLE', name: 'ZlibRect', parentIndex: { guid: guid(2), position: 'a' }, size: { x: 20, y: 20 } }],
      { compressData: raw => Uint8Array.from(nodeDeflateSync(raw)) }, // RFC 1950 zlib envelope (78 9c)
    )
    const { document: dZlib } = importFig(canvasZlib)
    validateDocument(dZlib)
    expect(Object.values(dZlib.nodes).some(n => n.name === 'ZlibRect')).toBe(true)

    // 3. ZIP32 versionNeeded=45 + empty ZIP64 extra 0x0001 + 16-byte prefix + 2100 entries (>2048)
    const entries: Array<{ name: string; data: Uint8Array; versionNeeded?: number; extra?: Uint8Array }> = [
      { name: 'canvas.fig', data: canvas, versionNeeded: 45, extra: Uint8Array.of(1, 0, 0, 0) },
    ]
    for (let i = 0; i < 2100; i++) {
      entries.push({ name: `meta/item-${i}.txt`, data: strToU8('x') })
    }
    const zip = buildZip(entries, new Uint8Array(16).fill(0x55))
    const { document: dZip } = importFig(zip)
    validateDocument(dZip)
    expect(Object.values(dZip.nodes).some(n => n.name === 'ZstdRect')).toBe(true)
  })

  test('rejects invalid UTF-8 / lone-surrogate Kiwi strings, >4096 schema defs before decode, and skips REMOVED/internalOnly orphans', () => {
    // Invalid UTF-8 bytes in Kiwi string
    const badUtf8Canvas = buildCanvas([
      { guid: guid(3), type: 'RECTANGLE', name: 'MARKER_ASCII_NAME', parentIndex: { guid: guid(2), position: 'a' }, size: { x: 10, y: 10 } },
    ], {
      compressData: raw => {
        const needle = strToU8('MARKER_ASCII_NAME')
        const idx = Buffer.from(raw).indexOf(needle)
        expect(idx).toBeGreaterThan(0)
        const mutated = raw.slice()
        mutated.set([0x80, 0x81, 0xc0, 0xaf], idx)
        return deflateSync(mutated)
      },
    })
    expect(() => decodeFig(badUtf8Canvas)).toThrow(/UTF-8/)

    // Schema >4096 definitions rejected by preflight varint check
    const hugeSchemaCanvas = buildCanvas([], {
      compressSchema: () => deflateSync(Uint8Array.of(0x81, 0x20, 0x00)), // varint 4097
    })
    expect(() => decodeFig(hugeSchemaCanvas)).toThrow(/schema 过大/)

    // Transitive REMOVED / internalOnly orphans skipped cleanly
    const orphanCanvas = buildCanvas([
      { guid: guid(3), type: 'FRAME', name: 'Live', parentIndex: { guid: guid(2), position: 'a' }, size: { x: 20, y: 20 } },
      { guid: guid(4), type: 'FRAME', name: 'RemovedParent', phase: 'REMOVED', parentIndex: { guid: guid(2), position: 'b' }, size: { x: 20, y: 20 } },
      { guid: guid(5), type: 'RECTANGLE', name: 'OrphanA', parentIndex: { guid: guid(4), position: 'a' }, size: { x: 10, y: 10 } },
      { guid: guid(6), type: 'FRAME', name: 'InternalParent', internalOnly: true, parentIndex: { guid: guid(2), position: 'c' }, size: { x: 20, y: 20 } },
      { guid: guid(7), type: 'RECTANGLE', name: 'OrphanB', parentIndex: { guid: guid(6), position: 'a' }, size: { x: 10, y: 10 } },
    ])
    const { document } = importFig(orphanCanvas)
    validateDocument(document)
    expect(Object.values(document.nodes).map(n => n.name)).toEqual(['Live'])
  })
})

describe('Issue #2818: ecosystem headers, external instances, v106 nodes & properties, TS/Rust parity', () => {
  test('admits fig-jam., fig-deck, fig-buzz, fig-site headers and .jam/.deck file extensions', () => {
    expect(preparedImportFormat('board.jam')).toBe('fig')
    expect(preparedImportFormat('slides.deck')).toBe('fig')
    for (const header of ['fig-jam.', 'fig-deck', 'fig-buzz', 'fig-site']) {
      const bytes = buildCanvas(
        [{ guid: guid(3), type: 'RECTANGLE', name: header, parentIndex: { guid: guid(2), position: 'a' }, size: { x: 20, y: 20 } }],
        { header },
      )
      const { document } = importFig(bytes)
      validateDocument(document)
      expect(Object.values(document.nodes)[0].name).toBe(header)
    }
  })

  test('external library INSTANCE strips dangling instance ref, preserves children, and passes TS + WASM validation', () => {
    const bytes = buildCanvas([
      {
        guid: guid(3), type: 'INSTANCE', name: 'ExtBtn',
        parentIndex: { guid: guid(2), position: 'a' }, size: { x: 80, y: 32 },
        symbolData: { symbolID: guid(999, 99), symbolOverrides: [{ guidPath: { guids: [] }, name: 'ExtBtnRenamed' }] },
      },
      {
        guid: guid(4), type: 'RECTANGLE', name: 'CachedBg',
        parentIndex: { guid: guid(3), position: 'a' }, size: { x: 80, y: 32 },
        fillPaints: [{ type: 'SOLID', color: { r: 0, g: 0.5, b: 1, a: 1 } }],
      },
    ])
    const { document, warnings } = importFig(bytes)
    validateDocument(document)
    validate_document_json(JSON.stringify(document))
    const inst = Object.values(document.nodes).find(n => n.name === 'ExtBtnRenamed')!
    expect(inst.instance).toBeUndefined()
    expect(inst.children).toHaveLength(1)
    expect(warnings.some(w => w.includes('缺少嵌入的主组件'))).toBe(true)
  })

  test('supports v106 nodes, BlendMode::UNSET, OKLCH gradients, legacy stackPadding, dormant SPACE_BETWEEN, weighted grow, and paintFilter detail', () => {
    const canvas = buildCanvas([
      { guid: guid(3), type: 'WIDGET', name: 'W', parentIndex: { guid: guid(2), position: 'a' }, size: { x: 30, y: 30 } },
      { guid: guid(4), type: 'SLIDE', name: 'S', parentIndex: { guid: guid(2), position: 'b' }, size: { x: 30, y: 30 } },
      { guid: guid(5), type: 'SHAPE_WITH_TEXT', name: 'Speech', shapeWithTextType: 'SPEECH_BUBBLE', parentIndex: { guid: guid(2), position: 'c' }, size: { x: 60, y: 40 }, textData: { characters: 'Hi' } },
      {
        guid: guid(6), type: 'FRAME', name: 'V106',
        parentIndex: { guid: guid(2), position: 'd' }, size: { x: 100, y: 60 },
        blendMode: 'UNSET',
        stackMode: 'HORIZONTAL',
        stackPadding: 16,
        stackCounterAlignContent: 'SPACE_BETWEEN',
        fillPaints: [
          {
            type: 'GRADIENT_LINEAR', interpolationColorSpace: 'OKLCH',
            stops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
          },
          {
            type: 'IMAGE', animatedImage: { hash: [0xaa, 0xbb] }, imageScaleMode: 'FILL',
            paintFilter: { exposure: 0.1, detail: 0.25, vignette: 0.4, brightness: -0.2 },
          },
        ],
        strokePaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }],
        strokeAlign: 'OFFSET',
        strokeWeight: 2,
      },
      {
        guid: guid(7), type: 'RECTANGLE', name: 'Grow2',
        parentIndex: { guid: guid(6), position: 'a' }, size: { x: 20, y: 20 },
        stackChildPrimaryGrow: 2,
      },
    ])
    const zip = buildZip([{ name: 'canvas.fig', data: canvas }, { name: 'images/aabb', data: PNG_1X1_RED }])
    const { document } = importFig(zip)
    validateDocument(document)
    validate_document_json(JSON.stringify(document))
    const frame = Object.values(document.nodes).find(n => n.name === 'V106')!
    expect(frame.blend).toBe('normal')
    expect(frame.layout?.padding).toEqual([16, 16, 16, 16])
    expect(frame.fills[0].colorInterpolation).toBe('oklch')
    expect(frame.fills[1].adjust?.detail).toBeCloseTo(0.25, 4)
    expect(frame.fills[1].adjust?.vignette).toBeCloseTo(0.4, 4)
    expect(frame.fills[1].adjust?.brightness).toBeCloseTo(-0.2, 4)
    expect(document.schemaVersion).toBeGreaterThanOrEqual(38)
  })
})

describe('Issue #2819: nested swapped overrides, Figma 2026 Slots, uniformScaleFactor, stroke styles, variable slot alignment & prototypes', () => {
  test('nested swapped component override renders BLUE in WASM instead of IconB default green', () => {
    const bytes = buildCanvas([
      { guid: guid(10), type: 'SYMBOL', name: 'IconA', parentIndex: { guid: guid(2), position: 'a' }, size: { x: 20, y: 20 }, transform: { m00: 1, m10: 0, m01: 0, m11: 1, m02: 100, m12: 0 } },
      { guid: guid(11), type: 'RECTANGLE', name: 'ShapeA', parentIndex: { guid: guid(10), position: 'a' }, size: { x: 20, y: 20 }, fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }] },
      { guid: guid(20), type: 'SYMBOL', name: 'IconB', parentIndex: { guid: guid(2), position: 'b' }, size: { x: 20, y: 20 }, transform: { m00: 1, m10: 0, m01: 0, m11: 1, m02: 140, m12: 0 } },
      { guid: guid(21), type: 'RECTANGLE', name: 'ShapeB', overrideKey: guid(21), parentIndex: { guid: guid(20), position: 'a' }, size: { x: 20, y: 20 }, fillPaints: [{ type: 'SOLID', color: { r: 0, g: 1, b: 0, a: 1 } }] },
      { guid: guid(30), type: 'SYMBOL', name: 'Button', parentIndex: { guid: guid(2), position: 'c' }, size: { x: 20, y: 20 }, transform: { m00: 1, m10: 0, m01: 0, m11: 1, m02: 180, m12: 0 } },
      { guid: guid(31), type: 'INSTANCE', name: 'SlotIcon', overrideKey: guid(31), parentIndex: { guid: guid(30), position: 'a' }, size: { x: 20, y: 20 }, symbolData: { symbolID: guid(10) } },
      {
        guid: guid(40), type: 'INSTANCE', name: 'OuterInst',
        parentIndex: { guid: guid(2), position: 'd' }, size: { x: 20, y: 20 },
        symbolData: {
          symbolID: guid(30),
          symbolOverrides: [
            { guidPath: { guids: [guid(31)] }, overriddenSymbolID: guid(20) },
            { guidPath: { guids: [guid(31), guid(21)] }, fillPaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 1, a: 1 } }] },
          ],
        },
      },
    ])
    const { document } = importFig(bytes)
    expect(renderWasmPixel(document, 30, 30, 10, 10)).toEqual([0, 0, 255, 255])
  })

  test('Figma 2026 filled Slot content renders BLUE in WASM instead of red placeholder', () => {
    const bytes = buildCanvas([
      {
        guid: guid(50), type: 'SYMBOL', name: 'Dialog',
        parentIndex: { guid: guid(2), position: 'a' }, size: { x: 20, y: 20 },
        transform: { m00: 1, m10: 0, m01: 0, m11: 1, m02: 100, m12: 0 },
        componentPropDefs: [{ id: guid(1, 9), name: 'Body', type: 'SLOT' }],
      },
      {
        guid: guid(51), type: 'FRAME', name: 'BodySlot',
        parentIndex: { guid: guid(50), position: 'a' }, size: { x: 20, y: 20 },
        componentPropRefs: [{ defID: guid(1, 9), componentPropNodeField: 'SLOT_CONTENT_ID' }],
      },
      {
        guid: guid(52), type: 'RECTANGLE', name: 'Placeholder',
        parentIndex: { guid: guid(51), position: 'a' }, size: { x: 20, y: 20 },
        fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }],
      },
      {
        guid: guid(60), type: 'INSTANCE', name: 'DialogInst',
        parentIndex: { guid: guid(2), position: 'b' }, size: { x: 20, y: 20 },
        symbolData: { symbolID: guid(50) },
        componentPropAssignments: [{ defID: guid(1, 9), value: {} }],
      },
      {
        guid: guid(61), type: 'RECTANGLE', name: 'CustomSlotChild',
        isSlotContent: true,
        parentIndex: { guid: guid(60), position: 'a' }, size: { x: 20, y: 20 },
        fillPaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 1, a: 1 } }],
      },
    ])
    const { document, warnings } = importFig(bytes)
    expect(warnings.some(w => w.includes('缺少定义'))).toBe(false)
    expect(renderWasmPixel(document, 30, 30, 10, 10)).toEqual([0, 0, 255, 255])
  })

  test('uniformScaleFactor, styleIdForStrokeFill, variable slot alignment (PATTERN/hidden img), and full prototypes work', () => {
    const canvas = buildCanvas([
      {
        guid: guid(100), type: 'RECTANGLE', name: 'BrandFill', styleType: 'FILL',
        parentIndex: { guid: guid(1), position: 'a' },
        fillPaints: [{ type: 'SOLID', color: { r: 0, g: 0.5, b: 1, a: 1 } }],
      },
      {
        guid: guid(101), type: 'VARIABLE_SET', name: 'Tokens',
        parentIndex: { guid: guid(1), position: 'b' },
        modes: [{ id: guid(102), name: 'Light' }],
      },
      {
        guid: guid(103), type: 'VARIABLE', name: 'Accent',
        variableSetID: { guid: guid(101) }, variableResolvedType: 'COLOR',
        variableDataValues: { entries: [{ modeID: guid(102), variableData: { value: { colorValue: { r: 0, g: 0, b: 1, a: 1 } } } }] },
      },
      {
        guid: guid(104), type: 'RECTANGLE', name: 'PatSrc',
        parentIndex: { guid: guid(2), position: 'a' }, size: { x: 10, y: 10 },
        fillPaints: [{ type: 'IMAGE', image: { hash: [0xaa, 0xbb] }, imageScaleMode: 'FILL' }],
      },
      {
        guid: guid(105), type: 'RECTANGLE', name: 'PatternSlot',
        parentIndex: { guid: guid(2), position: 'b' }, size: { x: 20, y: 20 },
        fillPaints: [
          { type: 'PATTERN', sourceNodeId: guid(104), scale: 1 },
          { type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 }, colorVar: { value: { alias: { guid: guid(103) } } } },
        ],
      },
      {
        guid: guid(106), type: 'RECTANGLE', name: 'HiddenImgSlot',
        parentIndex: { guid: guid(2), position: 'c' }, size: { x: 20, y: 20 },
        fillPaints: [
          { type: 'IMAGE', visible: false, image: { hash: [0xff, 0xfe] } },
          { type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 }, colorVar: { value: { alias: { guid: guid(103) } } } },
        ],
      },
      {
        guid: guid(110), type: 'SYMBOL', name: 'Card',
        parentIndex: { guid: guid(2), position: 'd' }, size: { x: 40, y: 40 },
        cornerRadius: 6, strokeWeight: 2,
        strokePaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }],
      },
      {
        guid: guid(111), type: 'TEXT', name: 'Title',
        parentIndex: { guid: guid(110), position: 'a' }, size: { x: 30, y: 16 },
        fontSize: 12, textData: { characters: 'Card' },
      },
      {
        guid: guid(112), type: 'INSTANCE', name: 'ScaledCard',
        parentIndex: { guid: guid(2), position: 'e' }, size: { x: 80, y: 80 },
        symbolData: {
          symbolID: guid(110),
          uniformScaleFactor: 2.0,
          symbolOverrides: [
            { guidPath: { guids: [] }, styleIdForStrokeFill: { guid: guid(100) }, propsAreBubbled: true },
            { guidPath: { guids: [guid(111)] }, textDecoration: 'UNDERLINE' },
          ],
        },
      },
      {
        guid: guid(120), type: 'FRAME', name: 'ScreenA',
        parentIndex: { guid: guid(2), position: 'f' }, size: { x: 100, y: 100 },
        prototypeInteractions: [
          {
            event: { interactionType: 'ON_CLICK' },
            actions: [
              {
                connectionType: 'INTERNAL_NODE', navigationType: 'NAVIGATE', transitionNodeID: guid(121),
                transitionType: 'PUSH_FROM_RIGHT', transitionDuration: 0.3, easingType: 'SPRING_PRESET_ONE',
              },
              {
                connectionType: 'SET_VARIABLE', targetVariable: { id: { guid: guid(103) } },
                targetVariableData: { dataType: 'ALIAS', resolvedDataType: 'COLOR', value: { alias: { guid: guid(103) } } },
              },
            ],
          },
          {
            event: { interactionType: 'ON_HOVER' },
            actions: [{
              connectionType: 'INTERNAL_NODE', navigationType: 'SCROLL_TO', transitionNodeID: guid(121),
              transitionType: 'SCROLL_ANIMATE', transitionDuration: 0.25, easingType: 'OUT_BACK_CUBIC',
            }],
          },
        ],
      },
      { guid: guid(121), type: 'FRAME', name: 'ScreenB', parentIndex: { guid: guid(2), position: 'g' }, size: { x: 100, y: 100 } },
    ])
    const zip = buildZip([{ name: 'canvas.fig', data: canvas }, { name: 'images/aabb', data: PNG_1X1_RED }])
    const { document } = importFig(zip)
    validateDocument(document)
    validate_document_json(JSON.stringify(document))
    const patNode = Object.values(document.nodes).find(n => n.name === 'PatternSlot')!
    expect(patNode.bindings?.['fills.1.color']).toBe('1:103')
    expect(patNode.bindings?.['fills.0.color']).toBeUndefined()
    const hidNode = Object.values(document.nodes).find(n => n.name === 'HiddenImgSlot')!
    expect(hidNode.bindings?.['fills.0.color']).toBe('1:103')
    const inst = Object.values(document.nodes).find(n => n.name === 'ScaledCard')!
    const titleId = Object.values(document.nodes).find(n => n.name === 'Title')!.id
    expect(inst.instance!.overrides['$root'].radii).toEqual([12, 12, 12, 12])
    expect((inst.instance!.overrides['$root'].styleRefs as Record<string, string>).strokes).toBeDefined()
    expect(inst.instance!.overrides[titleId].fontSize).toBe(24)
    expect((inst.instance!.overrides[titleId].textRuns as Array<{ underline?: boolean }>)[0].underline).toBe(true)
    const screenA = Object.values(document.nodes).find(n => n.name === 'ScreenA')!
    expect(document.prototype?.interactions?.[screenA.id]).toHaveLength(2)
  })
})

describe('Issue #2820: same-winding vectors, per-vertex caps, open/boolean corners, legacy outline masks, image rotation/PATTERN, rich text & FigJam', () => {
  test('same-winding NONZERO+NONZERO multi-region vector renders both red and blue in WASM', () => {
    const words: number[] = [6, 7, 2]
    const vnBytes: number[] = []
    const pushU32 = (u: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, u, true); vnBytes.push(...b) }
    const pushF32 = (f: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, f, true); vnBytes.push(...b) }
    words.forEach(pushU32)
    for (const [x, y] of [[0, 0], [20, 0], [40, 0], [40, 20], [20, 20], [0, 20]]) { pushU32(0); pushF32(x); pushF32(y) }
    for (const [a, b] of [[0, 1], [1, 4], [4, 5], [5, 0], [1, 2], [2, 3], [3, 4]]) {
      pushU32(0); pushU32(a); pushF32(0); pushF32(0); pushU32(b); pushF32(0); pushF32(0)
    }
    for (const w of [3, 1, 4, 0, 1, 2, 3]) pushU32(w)
    for (const w of [5, 1, 4, 4, 5, 6, 1]) pushU32(w)

    const bytes = buildCanvas([{
      guid: guid(3), type: 'VECTOR', name: 'TwoTone',
      parentIndex: { guid: guid(2), position: 'a' }, size: { x: 40, y: 20 },
      fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }],
      fillGeometry: [
        { windingRule: 'NONZERO', commandsBlob: 1, styleID: 1 },
        { windingRule: 'NONZERO', commandsBlob: 2, styleID: 2 },
      ],
      vectorData: {
        vectorNetworkBlob: 0,
        normalizedSize: { x: 40, y: 20 },
        styleOverrideTable: [
          { styleID: 1, fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }] },
          { styleID: 2, fillPaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 1, a: 1 } }] },
        ],
      },
    }], { blobs: [Uint8Array.from(vnBytes), encodeCommandsRect(0, 0, 20, 20), encodeCommandsRect(20, 0, 40, 20)] })
    const { document } = importFig(bytes)
    expect(renderWasmPixel(document, 40, 20, 10, 10)).toEqual([255, 0, 0, 255])
    expect(renderWasmPixel(document, 40, 20, 30, 10)).toEqual([0, 0, 255, 255])
  })

  test('per-vertex strokeCap preserves startMarker/endMarker, boolean UNION cornerRadius renders rounded, and legacy maskIsOutline renders visible', () => {
    // 1. Per-vertex strokeCap: v0=ARROW_LINES, v1=NONE & v0=CIRCLE_FILLED, v1=ARROW_LINES
    const lineBlob = (() => {
      const out: number[] = []
      const pushU32 = (u: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, u, true); out.push(...b) }
      const pushF32 = (f: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, f, true); out.push(...b) }
      pushU32(2); pushU32(1); pushU32(0)
      pushU32(1); pushF32(0); pushF32(10)
      pushU32(2); pushF32(40); pushF32(10)
      pushU32(0); pushU32(0); pushF32(0); pushF32(0); pushU32(1); pushF32(0); pushF32(0)
      return Uint8Array.from(out)
    })()
    const bytesCaps = buildCanvas([
      {
        guid: guid(3), type: 'VECTOR', name: 'StartOnly',
        parentIndex: { guid: guid(2), position: 'a' }, size: { x: 40, y: 20 },
        strokeWeight: 2, strokePaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }],
        vectorData: {
          vectorNetworkBlob: 0, normalizedSize: { x: 40, y: 20 },
          styleOverrideTable: [{ styleID: 1, strokeCap: 'ARROW_LINES' }, { styleID: 2, strokeCap: 'NONE' }],
        },
      },
      {
        guid: guid(4), type: 'VECTOR', name: 'MixedCaps',
        parentIndex: { guid: guid(2), position: 'b' }, size: { x: 40, y: 20 },
        strokeWeight: 2, strokePaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }],
        vectorData: {
          vectorNetworkBlob: 0, normalizedSize: { x: 40, y: 20 },
          styleOverrideTable: [{ styleID: 1, strokeCap: 'CIRCLE_FILLED' }, { styleID: 2, strokeCap: 'ARROW_LINES' }],
        },
      },
    ], { blobs: [lineBlob] })
    const { document: dCaps } = importFig(bytesCaps)
    validateDocument(dCaps)
    const startOnly = Object.values(dCaps.nodes).find(n => n.name === 'StartOnly')!
    expect(startOnly.strokes[0].startMarker).toBe('arrow')
    expect(startOnly.strokes[0].endMarker).toBeUndefined()
    const mixed = Object.values(dCaps.nodes).find(n => n.name === 'MixedCaps')!
    expect(mixed.strokes[0].startMarker).toBe('circle')
    expect(mixed.strokes[0].endMarker).toBe('arrow')

    // 2. Live BOOLEAN_OPERATION UNION cornerRadius: 20 renders rounded corner at (2, 2)
    const bytesBool = buildCanvas([
      {
        guid: guid(3), type: 'BOOLEAN_OPERATION', name: 'RoundedUnion',
        booleanOperation: 'UNION', cornerRadius: 20,
        parentIndex: { guid: guid(2), position: 'a' }, size: { x: 60, y: 60 },
        fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }],
      },
      { guid: guid(4), type: 'RECTANGLE', name: 'A', parentIndex: { guid: guid(3), position: 'a' }, size: { x: 60, y: 40 } },
      { guid: guid(5), type: 'RECTANGLE', name: 'B', parentIndex: { guid: guid(3), position: 'b' }, size: { x: 40, y: 60 } },
    ])
    const { document: dBool } = importFig(bytesBool)
    expect(renderWasmPixel(dBool, 60, 60, 2, 2)).toEqual([0, 0, 0, 0])
    expect(renderWasmPixel(dBool, 60, 60, 20, 20)).toEqual([255, 0, 0, 255])

    // 3. Legacy maskIsOutline: true without maskType or fillPaints renders red clipped pixels
    const bytesMask = buildCanvas([
      { guid: guid(3), type: 'FRAME', name: 'G', resizeToFit: true, parentIndex: { guid: guid(2), position: 'a' }, size: { x: 40, y: 40 } },
      { guid: guid(4), type: 'RECTANGLE', name: 'LegacyMask', mask: true, maskIsOutline: true, parentIndex: { guid: guid(3), position: 'a' }, size: { x: 20, y: 20 }, fillPaints: [] },
      { guid: guid(5), type: 'RECTANGLE', name: 'RedChild', parentIndex: { guid: guid(3), position: 'b' }, size: { x: 40, y: 40 }, fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }] },
    ])
    const { document: dMask } = importFig(bytesMask)
    const maskNode = Object.values(dMask.nodes).find(n => n.name === 'LegacyMask')!
    expect(maskNode.maskType).toBe('outline')
    expect(renderWasmPixel(dMask, 40, 40, 10, 10)).toEqual([255, 0, 0, 255])
    expect(renderWasmPixel(dMask, 40, 40, 30, 30)).toEqual([0, 0, 0, 0])
  })

  test('image FILL rotation, PATTERN tile preservation, rich text hyperlink/hidden fill/fontVariant*/RTL, and FigJam CONNECTOR/TABLE fidelity', () => {
    const canvas = buildCanvas([
      {
        guid: guid(3), type: 'RECTANGLE', name: 'RotImg',
        parentIndex: { guid: guid(2), position: 'a' }, size: { x: 40, y: 40 },
        fillPaints: [{ type: 'IMAGE', image: { hash: [0xaa, 0xbb] }, imageScaleMode: 'FILL', rotation: 90 }],
      },
      {
        guid: guid(4), type: 'RECTANGLE', name: 'PatImg',
        parentIndex: { guid: guid(2), position: 'b' }, size: { x: 40, y: 40 },
        fillPaints: [{
          type: 'PATTERN', sourceNodeId: guid(3),
          scale: 1.5, rotation: 45,
          patternTileType: 'HORIZONTAL_HEXAGONAL',
          patternSpacing: { x: 4, y: 8 },
          horizontalAlignment: 'CENTER', verticalAlignment: 'END',
        }],
      },
      {
        guid: guid(5), type: 'TEXT', name: 'RichText',
        parentIndex: { guid: guid(2), position: 'c' }, size: { x: 120, y: 40 },
        fontSize: 16,
        fontVariantNumericSpacing: 'TABULAR',
        fontVariantSlashedZero: true,
        fontVariantCommonLigatures: false,
        hyperlink: { url: 'https://node.example' },
        textData: {
          characters: 'AAABBBCCC',
          characterStyleIDs: [1, 1, 1, 0, 0, 0, 2, 2, 2],
          styleOverrideTable: [
            {
              styleID: 1,
              hyperlink: { url: 'https://inline.example' },
              fillPaints: [
                { type: 'SOLID', visible: false, color: { r: 1, g: 0, b: 0, a: 1 } },
                { type: 'SOLID', visible: true, color: { r: 0, g: 0, b: 1, a: 1 } },
              ],
            },
            { styleID: 2, fontSize: 20 },
          ],
          lines: [{ lineType: 'PLAIN', directionality: 'RTL' }],
        },
      },
      {
        guid: guid(6), type: 'CONNECTOR', name: 'Conn',
        parentIndex: { guid: guid(2), position: 'd' }, size: { x: 80, y: 20 },
        connectorStartCap: 'CIRCLE_FILLED',
        connectorEndCap: 'ARROW_LINES',
        textData: { characters: 'Approved' },
      },
      {
        guid: guid(7), type: 'TABLE', name: 'Tbl',
        parentIndex: { guid: guid(2), position: 'e' }, size: { x: 300, y: 100 },
        tableRowHeights: { entries: [{ id: guid(70), position: 'a', size: 30 }, { id: guid(71), position: 'b', size: 70 }] },
        tableColumnWidths: { entries: [{ id: guid(72), position: 'a', size: 100 }, { id: guid(73), position: 'b', size: 200 }] },
      },
      { guid: guid(8), type: 'TABLE_CELL', name: 'C00', parentIndex: { guid: guid(7), position: 'a' }, size: { x: 10, y: 10 } },
      { guid: guid(9), type: 'TABLE_CELL', name: 'C01', parentIndex: { guid: guid(7), position: 'b' }, size: { x: 10, y: 10 } },
    ])
    const zip = buildZip([{ name: 'canvas.fig', data: canvas }, { name: 'images/aabb', data: PNG_1X1_RED }])
    const { document } = importFig(zip)
    validateDocument(document)
    validate_document_json(JSON.stringify(document))

    const rotImg = Object.values(document.nodes).find(n => n.name === 'RotImg')!
    expect(rotImg.fills[0].transform).toBeDefined()

    const patImg = Object.values(document.nodes).find(n => n.name === 'PatImg')!
    expect(patImg.fills[0].tile).toMatchObject({
      mode: 'stagger_horizontal',
      rotation: 45,
      spacing: [4, 8],
      alignment: ['center', 'end'],
    })

    const rt = Object.values(document.nodes).find(n => n.name === 'RichText')!
    expect(rt.textStyle?.direction).toBe('rtl')
    expect(rt.textStyle?.features).toEqual(expect.arrayContaining(['tnum', 'zero', '-liga']))
    expect(rt.textRuns?.find(r => r.start === 0 && r.end === 3)).toMatchObject({
      link: 'https://inline.example',
      color: 'color(srgb 0 0 1 / 1)',
    })
    expect(rt.textRuns?.find(r => r.start === 3 && r.end === 6)).toMatchObject({
      link: 'https://node.example',
    })

    const conn = Object.values(document.nodes).find(n => n.name === 'Conn')!
    expect(conn.text).toBe('Approved')
    expect(conn.text).not.toContain('双击编辑')
    expect(conn.strokes[0].startMarker).toBe('circle')
    expect(conn.strokes[0].endMarker).toBe('arrow')

    const c01 = Object.values(document.nodes).find(n => n.name === 'C01')!
    expect(c01.transform[4]).toBe(100)
    expect(c01.width).toBe(200)
    expect(c01.height).toBe(30)
  })
})
