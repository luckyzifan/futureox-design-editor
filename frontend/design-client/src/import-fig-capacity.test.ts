import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { expect, test, vi } from 'vitest'
import { compileSchema, decodeBinarySchema } from 'kiwi-schema'
import { deflateSync, inflateSync, strToU8 } from 'fflate'
import { assertFigSourceLayerCount } from './import-fig-limits'
import { capacityFromMemory, documentCapacity, macosAvailableMemoryBytes } from './document-capacity'
import { figArchive, importFig } from './import-fig'
import { createImportedCopy } from './import-identity'
import { initializePicking, prepareDocumentForEditing } from './kernel/picking'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { Editor } from './engine'
import { VectorEngine } from './generated/design-kernel/design_kernel'

const schemaSeed = new Uint8Array(readFileSync(new URL(
  '../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig', import.meta.url,
)))
const seedCanvas = figArchive(schemaSeed)['canvas.fig']
const schemaLength = new DataView(seedCanvas.buffer, seedCanvas.byteOffset, seedCanvas.byteLength).getUint32(12, true)
const schemaPart = seedCanvas.slice(16, 16 + schemaLength)
const kiwiEncoder = compileSchema(decodeBinarySchema(inflateSync(schemaPart)))

function buildCanvas(nodeChanges: Record<string, unknown>[], blobs: Uint8Array[] = []) {
  const message = kiwiEncoder.encodeMessage({ blobs: blobs.map(bytes => ({ bytes })), nodeChanges })
  const parts = [schemaPart, deflateSync(message)]
  const bytes = new Uint8Array(12 + parts.reduce((n, part) => n + 4 + part.length, 0))
  const view = new DataView(bytes.buffer)
  bytes.set(strToU8('fig-kiwi')); view.setUint32(8, 15, true)
  let offset = 12
  for (const part of parts) { view.setUint32(offset, part.length, true); bytes.set(part, offset + 4); offset += part.length + 4 }
  return bytes
}

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function buildStoredZip(entries: { name: string; data: Uint8Array }[]) {
  const locals: Uint8Array[] = [], centrals: Uint8Array[] = []
  let localAt = 0, centralAt = 0
  const put16 = (b: Uint8Array, at: number, v: number) => new DataView(b.buffer, b.byteOffset, b.byteLength).setUint16(at, v, true)
  const put32 = (b: Uint8Array, at: number, v: number) => new DataView(b.buffer, b.byteOffset, b.byteLength).setUint32(at, v, true)
  for (const entry of entries) {
    const name = strToU8(entry.name), data = entry.data, crc = crc32(data)
    const local = new Uint8Array(30 + name.length)
    put32(local, 0, 0x04034b50); put16(local, 4, 20); put16(local, 6, 0x800); put16(local, 8, 0)
    put32(local, 14, crc); put32(local, 18, data.length); put32(local, 22, data.length)
    put16(local, 26, name.length); local.set(name, 30)
    const central = new Uint8Array(46 + name.length)
    put32(central, 0, 0x02014b50); put16(central, 4, 20); put16(central, 6, 20); put16(central, 8, 0x800); put16(central, 10, 0)
    put32(central, 16, crc); put32(central, 20, data.length); put32(central, 24, data.length)
    put16(central, 28, name.length); put32(central, 42, localAt); central.set(name, 46)
    locals.push(local, data); centrals.push(central)
    localAt += local.length + data.length; centralAt += central.length
  }
  const eocd = new Uint8Array(22)
  put32(eocd, 0, 0x06054b50); put16(eocd, 8, entries.length); put16(eocd, 10, entries.length)
  put32(eocd, 12, centralAt); put32(eocd, 16, localAt)
  const all = [...locals, ...centrals, eocd]
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of all) { out.set(part, at); at += part.length }
  return out
}

function readCheckedFixture(path: string, expectedSha256: string) {
  const buf = readFileSync(path)
  expect(createHash('sha256').update(buf).digest('hex')).toBe(expectedSha256)
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

test('FIG source layers follow the session node allowance and macOS vm_stat parser counts free + inactive queues', () => {
  // Issue #1339: 20,000 vector leaves, plus groups, the other page and containers.
  const session = capacityFromMemory(4 * 1024 * 1024 * 1024)
  expect(session.nodeCount).toBeGreaterThan(20_001)
  expect(() => assertFigSourceLayerCount(20_001, session.nodeCount)).not.toThrow()
  expect(() => assertFigSourceLayerCount(23_200, session.nodeCount)).not.toThrow()
  expect(() => assertFigSourceLayerCount(20_001, 20_000)).toThrow(/可容纳的 20000 个/)
  expect(() => assertFigSourceLayerCount(session.nodeCount, session.nodeCount)).not.toThrow()
  expect(() => assertFigSourceLayerCount(session.nodeCount + 1, session.nodeCount)).toThrow(/DOCUMENT_RESOURCE_LIMIT|可容纳的/)
  expect(() => assertFigSourceLayerCount(1.5, session.nodeCount)).toThrow(/数量无效/)

  const vmStat = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 100.\nPages inactive: 200.\nPages speculative: 75.\n'
  expect(macosAvailableMemoryBytes(vmStat)).toBe(300 * 16384)
  expect(macosAvailableMemoryBytes('unavailable')).toBeUndefined()
})

test('synthetic >64 MiB image-bearing .fig archive imports cleanly with embedded PNGs and ImageAdjust round-trip (#1362)', async () => {
  await initializePicking()
  // Skip only on ultra-constrained hosts whose total document budget cannot hold 92 MiB base64 JSON.
  if (documentCapacity().documentBytes < 110 * 1024 * 1024) return
  const minimalPng = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2,
    0, 0, 0, 144, 119, 83, 222, 0, 0, 0, 12, 73, 68, 65, 84, 8, 215, 99, 248, 207, 192, 0, 0,
    3, 1, 1, 0, 24, 221, 141, 176, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
  ])
  const padBytes = 8 * 1024 * 1024
  const paddedPng = new Uint8Array(minimalPng.length + 12 + padBytes)
  paddedPng.set(minimalPng.subarray(0, minimalPng.length - 12), 0)
  new DataView(paddedPng.buffer).setUint32(minimalPng.length - 12, padBytes, false)
  paddedPng.set(strToU8('tEXt'), minimalPng.length - 8)
  paddedPng.fill(65, minimalPng.length - 4, minimalPng.length - 4 + padBytes)
  paddedPng.set(minimalPng.subarray(minimalPng.length - 12), minimalPng.length + padBytes)

  const hashes = Array.from({ length: 9 }, (_, i) => new Array(20).fill(0x11 + i))
  const hex = (arr: number[]) => arr.map(v => v.toString(16).padStart(2, '0')).join('')
  const guid = (localID: number) => ({ sessionID: 1, localID })
  const canvas = buildCanvas([
    { guid: guid(1), type: 'DOCUMENT', name: 'Synthetic >64 MiB Draw', documentColorProfile: 'SRGB' },
    { guid: guid(2), type: 'CANVAS', name: 'Page 1', parentIndex: { guid: guid(1), position: 'a' } },
    { guid: guid(3), type: 'RECTANGLE', name: 'Image A', parentIndex: { guid: guid(2), position: 'a' },
      size: { x: 200, y: 150 }, fillPaints: [{
        type: 'IMAGE', opacity: 1, visible: true, image: { hash: hashes[0] },
        paintFilter: { exposure: 0.16, contrast: -0.3, vibrance: -0.16 },
      }] },
    ...hashes.slice(1).map((hash, i) => ({
      guid: guid(4 + i), type: 'RECTANGLE', name: `Image ${i + 2}`,
      parentIndex: { guid: guid(2), position: String.fromCharCode(98 + i) },
      size: { x: 200, y: 150 }, fillPaints: [{ type: 'IMAGE', opacity: 1, visible: true, image: { hash } }],
    })),
  ])
  const archiveBytes = buildStoredZip([
    { name: 'canvas.fig', data: canvas },
    { name: 'meta.json', data: strToU8('{"file_name":"Synthetic >64 MiB Draw"}') },
    ...hashes.map(hash => ({ name: `images/${hex(hash)}`, data: paddedPng })),
  ])
  expect(archiveBytes.byteLength).toBeGreaterThan(65 * 1024 * 1024)
  const imported = importFig(archiveBytes, 'Synthetic >64 MiB Draw')
  const prepared = prepareDocumentForEditing(createImportedCopy(imported.document))
  expect(Object.keys(prepared.nodes)).toHaveLength(9)
  const imgA = Object.values(prepared.nodes).find(n => n.name === 'Image A')!
  expect(imgA.fills[0].adjust?.highlightShadowThreshold).toBe(0.5)
}, 60_000)

test('one FIG image entry is Base64-encoded once for repeated fill references', async () => {
  await initializePicking()
  const guid = (localID: number) => ({ sessionID: 1, localID })
  const hash = new Array(20).fill(0x11)
  const canvas = buildCanvas([
    { guid: guid(1), type: 'DOCUMENT' },
    { guid: guid(2), type: 'CANVAS', parentIndex: { guid: guid(1), position: 'a' } },
    ...[3, 4, 5].map(id => ({ guid: guid(id), type: 'RECTANGLE', name: `Image ${id}`,
      parentIndex: { guid: guid(2), position: String(id) }, size: { x: 30, y: 30 },
      fillPaints: [{ type: 'IMAGE', visible: true, opacity: 1, image: { hash } }],
    })),
  ])
  const data = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2,
    0, 0, 0, 144, 119, 83, 222, 0, 0, 0, 12, 73, 68, 65, 84, 8, 215, 99, 248, 207, 192, 0, 0,
    3, 1, 1, 0, 24, 221, 141, 176, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
  ])
  const proto = Uint8Array.prototype as Uint8Array & { toBase64?: () => string }
  const base64 = typeof proto.toBase64 === 'function' ? vi.spyOn(proto, 'toBase64') : vi.spyOn(globalThis, 'btoa')
  try {
    const { document } = importFig(buildStoredZip([{ name: 'canvas.fig', data: canvas },
      { name: `images/${'11'.repeat(20)}`, data }]))
    const uris = Object.values(document.nodes).map(node => node.fills[0].image)
    expect(uris.every(u => u?.startsWith('data:image/png;base64,') && u === uris[0])).toBe(true)
    expect(base64).toHaveBeenCalledTimes(1)
  } finally { base64.mockRestore() }
})

test('#8066 repeated image strokes enter FD once and render the same PNG after reopening', async () => {
  await initializePicking()
  const guid = (localID: number) => ({ sessionID: 1, localID })
  const hash = new Array(20).fill(0x42)
  const canvas = buildCanvas([
    { guid: guid(1), type: 'DOCUMENT' },
    { guid: guid(2), type: 'CANVAS', parentIndex: { guid: guid(1), position: 'a' } },
    ...Array.from({ length: 9 }, (_, i) => ({
      guid: guid(3 + i), type: 'RECTANGLE', name: 'Stroke ' + i,
      parentIndex: { guid: guid(2), position: String.fromCharCode(97 + i) },
      size: { x: 12 + i, y: 12 + i }, strokeWeight: 2, strokeAlign: 'INSIDE',
      strokePaints: [{ type: 'IMAGE', visible: true, opacity: 1 - i / 16, image: { hash } }],
    })),
  ])
  // Add a valid ancillary tEXt chunk to a red pixel. Nine uses now exceed
  // the 8 MiB duplicate threshold without changing any decoded pixels.
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVQI12P4z8AAAAMBAQAY3Y2wAAAAAElFTkSuQmCC', 'base64')
  const text = Buffer.alloc(768 * 1024 + 12, 65)
  text.writeUInt32BE(text.length - 12)
  text.write('tEXtComment\0', 4)
  text.writeUInt32BE(crc32(text.subarray(4, -4)), text.length - 4)
  const padded = Buffer.concat([pixel.subarray(0, -12), text, pixel.subarray(-12)])
  const read = (data: Uint8Array) => importFig(buildStoredZip([
    { name: 'canvas.fig', data: canvas }, { name: 'images/' + '42'.repeat(20), data },
  ])).document
  const imported = read(padded)
  const refs = Object.values(imported.nodes).map(n => n.strokes[0].paint.image)
  expect(refs.length).toBe(9)
  expect(new Set(refs).size).toBe(1)
  expect(refs[0]?.startsWith('fd-raster:')).toBe(true)
  expect(imported.designSystem?.rasterAssets?.[refs[0]!] === 'data:image/png;base64,' + padded.toString('base64')).toBe(true)
  expect(JSON.stringify(imported).length).toBeLessThan(2 * 1024 * 1024)
  const prepared = prepareDocumentForEditing(createImportedCopy(imported))
  const reopened = prepareDocumentForEditing(decodeDocumentBinary(encodeDocumentBinary(prepared)))
  const inline = read(pixel)
  expect(inline.designSystem?.rasterAssets).toBeUndefined()
  const engine = new VectorEngine()
  try {
    const render = (doc: typeof imported) => {
      engine.load_document(JSON.stringify(doc))
      const options = JSON.stringify({ pageId: doc.pages[0].id, width: 48, height: 48,
        view: { x: 0, y: 0, zoom: 2 }, transparent: true, rasterProfile: 'analytic' })
      expect(engine.render_rgba(options).some((v, i) => i % 4 === 3 && v > 0)).toBe(true)
      return engine.render_png(options)
    }
    expect(render(reopened)).toEqual(render(prepareDocumentForEditing(createImportedCopy(inline))))
  } finally { engine.free() }
}, 30_000)

test('synthetic two-page 23,000-vector .fig imports, edits, undoes, and round-trips .fd (#1339)', async () => {
  await initializePicking()
  const guid = (localID: number) => ({ sessionID: 1, localID })
  const solid = [{ type: 'SOLID', opacity: 1, visible: true, color: { r: 0.2, g: 0.5, b: 0.9, a: 1 } }]
  const changes: Record<string, unknown>[] = [
    { guid: guid(1), type: 'DOCUMENT', name: '23k Vectors', documentColorProfile: 'SRGB' },
    { guid: guid(2), type: 'CANVAS', name: 'V3000', parentIndex: { guid: guid(1), position: 'a' } },
    { guid: guid(3), type: 'CANVAS', name: 'V20000', parentIndex: { guid: guid(1), position: 'b' } },
    { guid: guid(10), type: 'FRAME', name: 'Board V3000', parentIndex: { guid: guid(2), position: 'a' }, size: { x: 2400, y: 1500 }, fillPaints: [] },
    { guid: guid(11), type: 'FRAME', name: 'Board V20000', parentIndex: { guid: guid(3), position: 'a' }, size: { x: 4800, y: 3000 }, fillPaints: [] },
  ]
  let nextId = 100
  for (let i = 0; i < 3_000; i++) {
    changes.push({
      guid: guid(nextId++), type: 'VECTOR', name: `v3k-${i}`,
      parentIndex: { guid: guid(10), position: `p${String(i).padStart(5, '0')}` },
      size: { x: 12, y: 12 }, fillPaints: solid,
    })
  }
  for (let row = 0; row < 125; row++) {
    const rowId = nextId++
    changes.push({
      guid: guid(rowId), type: 'FRAME', resizeToFit: true, name: `Row ${row}`,
      parentIndex: { guid: guid(11), position: `r${String(row).padStart(4, '0')}` },
      size: { x: 4800, y: 24 }, fillPaints: [],
    })
    for (let col = 0; col < 160; col++) {
      changes.push({
        guid: guid(nextId++), type: 'VECTOR', name: `v20k-${row}-${col}`,
        parentIndex: { guid: guid(rowId), position: `c${String(col).padStart(4, '0')}` },
        size: { x: 12, y: 12 }, fillPaints: solid,
      })
    }
  }
  const figBytes = buildCanvas(changes)
  const imported = importFig(figBytes, '23k Vectors')
  const prepared = prepareDocumentForEditing(createImportedCopy(imported.document))
  expect(prepared.pages.map(p => p.name)).toEqual(['V3000', 'V20000'])
  expect(Object.keys(prepared.nodes)).toHaveLength(23_127)

  const editor = new Editor(prepared)
  try {
    const boardId = editor.state.doc.pages[1].children[0]
    editor.change('edit V20000 board opacity', draft => { draft.nodes[boardId].opacity = 0.75 })
    expect(editor.state.doc.nodes[boardId].opacity).toBe(0.75)
    editor.undo()
    expect(editor.state.doc.nodes[boardId].opacity).toBe(1)
    editor.redo()
    expect(editor.state.doc.nodes[boardId].opacity).toBe(0.75)

    const fd = encodeDocumentBinary(editor.state.doc)
    const reopened = prepareDocumentForEditing(decodeDocumentBinary(fd))
    expect(Object.keys(reopened.nodes)).toHaveLength(23_127)
    expect(reopened.nodes[boardId].opacity).toBe(0.75)
  } finally {
    editor.dispose()
  }
}, 120_000)

test('Figma Draw constructs, uniform FLEX GRID, dormant layout bindings, and pixel lineHeight variables import and edit cleanly (#1362)', async () => {
  await initializePicking()
  const guid = (localID: number) => ({ sessionID: 1, localID })
  const flexTrack = (id: { sessionID: number; localID: number }, value = 1) => ({
    id,
    trackSize: {
      minSizing: { type: 'FLEX', value },
      maxSizing: { type: 'FLEX', value },
    },
  })
  const baseChanges: Record<string, unknown>[] = [
    { guid: guid(1), type: 'DOCUMENT', name: 'Figma Draw Synthetic', documentColorProfile: 'SRGB' },
    { guid: guid(2), type: 'CANVAS', name: 'Page 1', parentIndex: { guid: guid(1), position: 'a' } },
    { guid: guid(3), type: 'VARIABLE_SET', name: 'Tokens', key: 'tokens', variableSetModes: [
      { name: 'Mode 1', id: guid(901) },
      { name: 'Mode 2', id: guid(902) },
    ] },
    { guid: guid(4), type: 'VARIABLE', name: 'body/lineHeight', key: 'lh', variableResolvedType: 'FLOAT',
      variableSetID: { assetRef: { key: 'tokens' } }, variableScopes: ['LINE_HEIGHT'],
      variableDataValues: { entries: [
        { modeID: guid(901), variableData: { value: { floatValue: 16 } } },
        { modeID: guid(902), variableData: { value: { floatValue: 24 } } },
      ] } },
    { guid: guid(10), type: 'TRANSFORM', name: 'Repeater', parentIndex: { guid: guid(2), position: 'a' }, size: { x: 200, y: 200 } },
    { guid: guid(11), type: 'TEXT_PATH', name: 'Curved label', parentIndex: { guid: guid(10), position: 'a' },
      size: { x: 120, y: 24 }, fontSize: 14, lineHeight: { units: 'PIXELS', value: 0 }, textData: { characters: 'Draw path' } },
    { guid: guid(12), type: 'FRAME', name: 'Pattern & Pill', parentIndex: { guid: guid(2), position: 'b' },
      size: { x: 96, y: 96 }, cornerRadius: 11_162_791, stackMode: 'NONE',
      fillPaints: [
        { type: 'PATTERN', opacity: 1, visible: true },
        { type: 'SOLID', color: { r: 0.2, g: 0.4, b: 0.8, a: 1 }, opacity: 1, visible: true },
      ],
      effects: [{ type: 'GRAIN', visible: true, radius: 4, noiseSize: { x: 0, y: 0 } }],
      variableConsumptionMap: { entries: [
        { variableField: 'STACK_SPACING', variableData: { dataType: 'ALIAS', resolvedDataType: 'FLOAT', value: { alias: { guid: guid(4) } } } },
      ] } },
    { guid: guid(13), type: 'BOOLEAN_OPERATION', name: 'Empty Union', parentIndex: { guid: guid(2), position: 'c' },
      booleanOperation: 'UNION', size: { x: Number.NaN, y: Number.NaN },
      transform: { m00: Number.NaN, m01: Number.NaN, m02: Number.NaN, m10: Number.NaN, m11: Number.NaN, m12: Number.NaN } },
    { guid: guid(14), type: 'FRAME', name: 'See it in action', parentIndex: { guid: guid(2), position: 'd' },
      size: { x: 600, y: 720 }, stackMode: 'GRID',
      stackHorizontalPadding: 28, stackVerticalPadding: 28, stackPaddingRight: 28, stackPaddingBottom: 28,
      gridColumnGap: 24, gridRowGap: 24,
      gridColumns: { entries: [{ id: guid(801), position: '!' }] },
      gridRows: { entries: [{ id: guid(802), position: '!' }] },
      gridColumnsSizing: { entries: [flexTrack(guid(801))] },
      gridRowsSizing: { entries: [flexTrack(guid(802))] } },
    { guid: guid(15), type: 'FRAME', name: 'Video aside', parentIndex: { guid: guid(14), position: 'a' },
      size: { x: 544, y: 664 }, stackChildPrimaryGrow: 1, stackChildAlignSelf: 'STRETCH',
      gridChildHorizontalAlign: 'MIN', gridChildVerticalAlign: 'MIN' },
    { guid: guid(16), type: 'TEXT', name: 'Body copy', parentIndex: { guid: guid(15), position: 'a' },
      size: { x: 200, y: 24 }, fontSize: 11, lineHeight: { units: 'PIXELS', value: 16 }, textData: { characters: 'Hello' },
      variableConsumptionMap: { entries: [
        { variableField: 'LINE_HEIGHT', variableData: { dataType: 'ALIAS', resolvedDataType: 'FLOAT', value: { alias: { guid: guid(4) } } } },
      ] } },
  ]
  const imported = importFig(buildCanvas(baseChanges), 'Figma Draw Synthetic')
  const prepared = prepareDocumentForEditing(createImportedCopy(imported.document))
  const byName = (name: string) => Object.values(prepared.nodes).find(n => n.name === name)!
  expect(byName('Repeater').kind).toBe('group')
  expect(byName('Curved label').kind).toBe('text')
  expect(byName('Curved label').textStyle?.lineHeight).toBe(0.1)
  expect(byName('Pattern & Pill').radii).toEqual([1e7, 1e7, 1e7, 1e7])
  expect(byName('Pattern & Pill').fills).toHaveLength(1)
  expect(byName('Pattern & Pill').bindings?.['layout.gap']).toBeUndefined()
  expect(byName('Empty Union').booleanOperation).toBeUndefined()
  expect(byName('See it in action').layout).toMatchObject({ mode: 'grid', columns: 1, fillRows: true, gap: 24, lineGap: 24 })
  expect(byName('Video aside').transform.slice(4)).toEqual([28, 28])
  expect(byName('Body copy').textStyle?.lineHeightPixels).toBe(16)

  // Non-uniform 1fr / 2fr GRID tracks import natively as heterogeneous Grid tracks.
  const nonUniform = structuredClone(baseChanges)
  const gridRecord = nonUniform.find(c => c.name === 'See it in action')!
  gridRecord.gridColumns = { entries: [{ id: guid(801), position: '!' }, { id: guid(803), position: '"' }] }
  gridRecord.gridColumnsSizing = { entries: [flexTrack(guid(801), 1), flexTrack(guid(803), 2)] }
  const nonUniformImported = importFig(buildCanvas(nonUniform))
  const nonUniformPrepared = prepareDocumentForEditing(createImportedCopy(nonUniformImported.document))
  const nonUniformGrid = Object.values(nonUniformPrepared.nodes).find(n => n.name === 'See it in action')!
  expect(nonUniformGrid.layout).toMatchObject({
    mode: 'grid',
    columns: 2,
    gridColumns: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 2 }],
  })

  // Unequal minmax(FIXED 100, FIXED 300) tracks stay as native minmax tracks.
  const minmax = structuredClone(baseChanges)
  minmax.find(c => c.name === 'See it in action')!.gridColumnsSizing = {
    entries: [{ id: guid(801), trackSize: { minSizing: { type: 'FIXED', value: 100 }, maxSizing: { type: 'FIXED', value: 300 } } }],
  }
  const minmaxImported = importFig(buildCanvas(minmax))
  const minmaxPrepared = prepareDocumentForEditing(createImportedCopy(minmaxImported.document))
  const minmaxGrid = Object.values(minmaxPrepared.nodes).find(n => n.name === 'See it in action')!
  expect(minmaxGrid.layout).toMatchObject({
    mode: 'grid',
    columns: 1,
    gridColumns: [{ mode: 'hug', min: 100, max: 300 }],
  })
  const minmaxNote = (minmaxImported.document.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: { figUntranslated?: string } }>)[minmaxGrid.id]?.bindings?.figUntranslated
  expect(minmaxNote ?? '').not.toContain('stackMode=GRID(non-uniform tracks retained')

  // Malformed GRID without column tracks still rejects cleanly.
  const malformed = structuredClone(baseChanges)
  malformed.find(c => c.name === 'See it in action')!.gridColumns = { entries: [] }
  expect(() => importFig(buildCanvas(malformed))).toThrow(/stackMode=GRID/)
})

const DRAW_PLAYGROUND_PATH = process.env.DRAW_PLAYGROUND_FIG || ''
test.skipIf(!DRAW_PLAYGROUND_PATH || !existsSync(DRAW_PLAYGROUND_PATH))('real Figma Draw Playground (Community).fig opens and prepares for editing (#1362)', async () => {
  await initializePicking()
  const sha = 'cae93e80a516c494dc866a1f092c29bdbef3427ec92044651cdeb0be8e48da90'
  const bytes = readCheckedFixture(DRAW_PLAYGROUND_PATH, sha)
  const imported = importFig(bytes, 'Figma Draw Playground (Community)')
  expect(Object.keys(imported.document.nodes)).toHaveLength(8_908)
  const imageCount = Object.values(imported.document.nodes).filter(n => n.fills.some(f => f.kind === 'image')).length
  expect(imageCount).toBeGreaterThan(50)
  // Full component expansion produces 230.4 MiB JSON; run full Editor admission whenever host headroom permits.
  if (documentCapacity().documentBytes >= 235 * 1024 * 1024) {
    const prepared = prepareDocumentForEditing(createImportedCopy(imported.document))
    const editor = new Editor(prepared)
    try {
      expect(Object.keys(editor.state.doc.nodes).length).toBeGreaterThan(20_000)
    } finally {
      editor.dispose()
    }
  }
  readCheckedFixture(DRAW_PLAYGROUND_PATH, sha)
}, 180_000)

const GOLD_PREVIEW_PATH = process.env.GOLD_PREVIEW_FIG || ''
test.skipIf(!GOLD_PREVIEW_PATH || !existsSync(GOLD_PREVIEW_PATH))('real gold-preview.fig expands 38,323 nodes, edits, round-trips .fd, and compiles GPU packet (#1367)', async () => {
  await initializePicking()
  const sha = '8e54efe5f1e11a1bf3cce669a4de8e3fa42047f4325472da2d8cd3b152c2da33'
  const bytes = readCheckedFixture(GOLD_PREVIEW_PATH, sha)
  const imported = importFig(bytes, 'gold-preview')
  let validatedJson = ''
  const prepared = prepareDocumentForEditing(createImportedCopy(imported.document), j => { validatedJson = j })
  expect(Object.keys(prepared.nodes)).toHaveLength(38_323)
  const editor = new Editor(prepared)
  try {
    const inst = Object.values(editor.state.doc.nodes).find(n => n.instance && !n.instanceOrigin)!
    const origOpacity = inst.opacity
    editor.change('edit gold-preview instance', draft => { draft.nodes[inst.id].opacity = 0.5 })
    expect(editor.state.doc.nodes[inst.id].opacity).toBe(0.5)
    editor.undo()
    expect(editor.state.doc.nodes[inst.id].opacity).toBe(origOpacity)
    const fd = encodeDocumentBinary(editor.state.doc)
    const reopened = prepareDocumentForEditing(decodeDocumentBinary(fd))
    expect(Object.keys(reopened.nodes)).toHaveLength(38_323)
    const engine = new VectorEngine()
    try {
      engine.load_font(readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)))
      engine.load_document(validatedJson)
      const packet = engine.compile_gpu_packet(JSON.stringify({
        pageId: prepared.pages[0].id, width: 1440, height: 900, view: { x: 0, y: 0, zoom: 1 }, rasterProfile: 'figmaSubpixel',
      }))
      expect(packet.byteLength).toBeGreaterThan(0)
    } finally {
      engine.free()
    }
  } finally {
    editor.dispose()
  }
  readCheckedFixture(GOLD_PREVIEW_PATH, sha)
}, 240_000)

