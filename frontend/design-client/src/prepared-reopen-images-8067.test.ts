import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest'
import { freezeOwnedDocument, immutableDocument } from './immutable-document'
import { blank, node, paint, stroke, validateDocument, type DesignDocument, type DesignNode, type Paint } from './model'
import { inlineImageReader } from './prepared-inline-images'
import { installTestGlobals } from './test-dom'
import { postPrepared, receivePrepared } from './prepared-node-transfer'

const count = 120
const units = 160 * 1024
const id = (i: number) => 'layer-' + i
function row(i: number, tail: string, size = units) {
  const layer = node(i % 4 < 2 ? 'rectangle' : 'frame')
  layer.id = id(i)
  const value = {
    ...paint('#ffffff', 'image'),
    image: 'data:image/png;base64,' + String(i).padStart(4, '0') + 'A'.repeat(size) + tail,
  }
  const fields = i % 2 ? { strokes: [{ ...stroke(), paint: value }] } : { fills: [value] }
  if (i % 4 < 2) Object.assign(layer, fields)
  else layer.instance = { componentId: 'master', overrides: { $root: fields }, propertyValues: {} }
  return layer
}

function image(layer: DesignNode, i: number) {
  const fields = layer.instance?.overrides.$root ?? layer
  return i % 2 ? (fields.strokes as DesignNode['strokes'])[0].paint.image : (fields.fills as Paint[])[0].image
}

// Exercise actual structured clones, retaining only the published rows. A
// cached source JSON or a test spy retaining messages would mask the cost.
async function receive(tail: string, rows = count) {
  const document = blank()
  const { port1, port2 } = new MessageChannel()
  port2.onmessage = ({ data: offset }: MessageEvent<number>) => {
    port2.postMessage({ offset, block: { [id(offset)]: row(offset, tail) } })
  }
  try {
    await new Promise<void>((resolve, reject) => receivePrepared(
      { nodeCount: rows, rasterCount: 0, port: port1 }, { document, validatedJson: '{}' }, resolve, reject,
    ))
    return document.nodes
  } finally {
    port2.onmessage = null
    port2.close()
  }
}

function heapSampler() {
  const gc = (globalThis as { gc?: () => void }).gc ?? (() => {
    setFlagsFromString('--expose_gc')
    try { return runInNewContext('gc') as () => void }
    finally { setFlagsFromString('--no-expose_gc') }
  })()
  return async function retained() {
    // Leave the WeakRef keep-alive job and let the port discard its last message.
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()
    return process.memoryUsage().heapUsed
  }
}

test('#8067 reopening the same inline images retains one payload while edited images remain independent', async () => {
  const retained = heapSampler()
  const first = await receive('AAAA')
  expect(freezeOwnedDocument(first)).toBe(true)
  const baseline = await retained()
  const copy = await receive('AAAA')
  expect(freezeOwnedDocument(copy)).toBe(true)
  const reopened = await retained()
  const edited = await receive('AAAB')
  const changed = await retained()
  for (let i = 0; i < count; i++) {
    const key = id(i)
    expect(immutableDocument(copy[key])).toBe(true)
    expect(copy[key] === first[key]).toBe(false)
    expect(copy[key].fills === first[key].fills).toBe(false)
    expect(image(copy[key], i) === image(first[key], i)).toBe(true)
    expect(image(edited[key], i)?.endsWith('B')).toBe(true)
    expect(image(first[key], i)?.endsWith('A')).toBe(true)
  }
  // The changed last byte forces a distinct payload for every row. Allow
  // ample space for independent row metadata and VM accounting noise.
  expect(changed - reopened).toBeGreaterThan(count * units * 0.75)
  expect(reopened - baseline).toBeLessThan(count * units * 0.2)
})

test('#8067 a previous mutable node table cannot participate in image reuse', async () => {
  const prior = await receive('AAAA', 1)
  Object.defineProperty(prior, id(0), { get() { throw Error('unexpected read') } })
  const copy = await receive('AAAB', 1)
  expect(image(copy[id(0)], 0)?.endsWith('B')).toBe(true)
})

// Retain the wire and the published graph for each document. The 34 MiB
// of image data crosses both the direct-clone and per-row size limits.
const rows = 17, size = 2 * 1024 * 1024
async function streamed(name: string, tail: string, reverse = false) {
  const document = blank(name)
  for (let j = 0; j < rows; j++) {
    const layer = row(reverse ? rows - 1 - j : j, tail, size)
    layer.name = '图像 ' + j
    document.nodes[layer.id] = layer
    document.pages[0].children.push(layer.id)
  }
  return transfer(document, rows)
}

async function transfer(document: DesignDocument, expected: number) {
  type Header = Parameters<typeof receivePrepared>[1]
  let reply!: { header: Header; stream: Parameters<typeof receivePrepared>[0] }
  installTestGlobals({ self: { postMessage(message: typeof reply, options: StructuredSerializeOptions) {
    reply = structuredClone(message, options)
  } } })
  try { postPrepared({ document, validatedJson: JSON.stringify(document) }, value => value) }
  finally { vi.unstubAllGlobals() }
  const { header, stream } = reply
  try {
    if (expected) expect(stream.inlineImages).toHaveLength(expected)
    else expect(stream.inlineImages).toBeUndefined()
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    return header
  } finally { stream.port.close() }
}

test.each([false, true])('#8067 reopen multi-block paints in the model and validated text (reverse: %s)', async reverse => {
  const retained = heapSampler()
  const original = await streamed('source', 'AAAA')
  expect(freezeOwnedDocument(original.document)).toBe(true)
  const start = await retained()
  const copy = await streamed('copy', 'AAAA', reverse)
  expect(freezeOwnedDocument(copy.document)).toBe(true)
  const reopened = await retained()
  const edited = await streamed('edited', 'AAAB')
  const changed = await retained()
  // The edited document's rows are frozen, but its table is still mutable.
  const untrusted = await streamed('untrusted', 'AAAB')
  const mutable = await retained()
  for (let i = 0; i < rows; i++) {
    const a = original.document.nodes[id(i)], b = copy.document.nodes[id(i)]
    expect(immutableDocument(b)).toBe(true)
    expect(a === b).toBe(false)
    if (a.instance) expect(a.instance.overrides === b.instance?.overrides).toBe(false)
    else expect(i % 2 ? a.strokes === b.strokes : a.fills === b.fills).toBe(false)
    expect(image(a, i) === image(b, i)).toBe(true)
    expect(image(a, i)?.endsWith('A')).toBe(true)
    expect(image(edited.document.nodes[id(i)], i)?.endsWith('B')).toBe(true)
  }
  // Flattening the wires for exact comparison would distort heap samples.
  for (const value of [original, copy, edited, untrusted]) {
    expect(value.validatedJson === JSON.stringify(value.document)).toBe(true)
  }
  expect(mutable - changed).toBeGreaterThan(rows * size * 0.75)
  expect(changed - reopened).toBeGreaterThan(rows * size * 0.75)
  expect(reopened - start).toBeLessThan(rows * size * 0.2)
})

test('#8067 FD key sorting keeps embedded PNGs shared after a rename without changing layer order', async () => {
  const { encodePngFromRgba } = await import('./animation-export')
  const { encodeDocumentBinary, decodeDocumentBinary } = await import('./kernel/binfmt')
  const count = 12
  const document = blank('Photos')
  document.schemaVersion = 38
  const pixels = new Uint8Array(544 * 512 * 4)
  let seed = 8067
  for (let i = count; i > 0; i--) {
    const layer = node('rectangle', i * 8, 0, 8, 8)
    layer.id = '00000000-0000-4000-8000-' + String(i).padStart(12, '0')
    for (let at = 0; at < pixels.length; at++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      pixels[at] = seed >>> 24
    }
    const image = 'data:image/png;base64,' + Buffer.from(encodePngFromRgba(pixels, 544, 512)).toString('base64')
    layer.fills = [{ ...paint('#ffffff', 'image'), image }]
    document.nodes[layer.id] = layer
    document.pages[0].children.push(layer.id)
  }
  const original = await transfer(validateDocument(document), count)
  expect(freezeOwnedDocument(original.document)).toBe(true)
  const ids = Object.keys(original.document.nodes)
  document.nodes[ids[0]].name = 'Edited'
  const fd = encodeDocumentBinary(document)
  const decoded = validateDocument(decodeDocumentBinary(fd))
  expect(Object.keys(decoded.nodes)).toEqual([...ids].reverse())
  const retained = heapSampler()
  const start = await retained()
  const reopened = await transfer(decoded, count)
  const delta = (await retained()) - start
  expect(reopened.document.pages[0].children).toEqual(ids)
  expect(reopened.document.nodes[ids[0]].name).toBe('Edited')
  for (const id of ids) {
    expect(reopened.document.nodes[id].fills[0].image === original.document.nodes[id].fills[0].image).toBe(true)
  }
  expect(reopened.validatedJson === JSON.stringify(decoded)).toBe(true)
  expect(delta).toBeLessThan(fd.length * 0.2)
})

test('#8067 ambiguous image hints preserve same-position sharing and never substitute a changed tail', async () => {
  const count = 9
  const open = async (reverse: boolean) => {
    const document = blank()
    for (let i = 0; i < count; i++) {
      const layer = row(0, String(reverse ? count - 1 - i : i).padStart(4, '0'), size)
      layer.id = id(i)
      document.nodes[layer.id] = layer
      document.pages[0].children.push(layer.id)
    }
    const result = await transfer(document, count)
    expect(freezeOwnedDocument(result.document)).toBe(true)
    return result
  }
  const retained = heapSampler()
  const original = await open(false)
  const start = await retained()
  const copy = await open(false)
  const reopened = await retained()
  const changed = await open(true)
  for (let i = 0; i < count; i++) {
    const value = (doc: DesignDocument) => doc.nodes[id(i)].fills[0].image!
    expect(value(original.document) === value(copy.document)).toBe(true)
    expect(value(changed.document).endsWith(String(count - 1 - i).padStart(4, '0'))).toBe(true)
  }
  expect(changed.validatedJson === JSON.stringify(changed.document)).toBe(true)
  expect(reopened - start).toBeLessThan(count * size * 0.2)
})

test('#8067 image hints require an exact length and all blocks, including the first and last', () => {
  const prefix = 'data:image/png;base64,'
  const a = prefix + 'A'.repeat(units), b = prefix + 'B'.repeat(units)
  const suffix = 'BCDE'
  const slot = { row: 0, field: 'fills' as const, index: 0, start: 12, length: a.length + suffix.length }
  const reader = (old: string) => inlineImageReader([slot], slot.length + 15, 1, 0, () => old)
  for (const previous of [a + suffix, b + suffix, a + suffix + 'ABCD', a + 'BCEF']) {
    const stream = reader(previous)
    expect(stream.validateBlock(1, 0, a)).toBeUndefined()
    const matched = stream.validateBlock(1, a.length, suffix)
    expect(matched === (previous === a + suffix ? previous : undefined)).toBe(true)
  }
  const corrupt = reader(a + suffix)
  corrupt.validateBlock(1, 0, a)
  expect(() => corrupt.validateBlock(1, a.length, 'BCD!')).toThrow(/分批/)
  const large = { ...slot, length: 8 * 1024 * 1024 + 1 }
  const stream = inlineImageReader([large], large.length + 15, 1, 0, () => { throw Error('unbounded comparison') })
  expect(stream.validateBlock(1, 0, a)).toBeUndefined()
})

test.each([
  { side: 512, count: 16, streamed: true },
  { side: 120, count: 240, streamed: false },
])('#8066/#8067 share repeated inline images in a single FD transfer without a Sketch archive (streamed: $streamed)', async ({ side, count, streamed }) => {
  const { encodePngFromRgba } = await import('./animation-export')
  const { encodeDocumentBinary, decodeDocumentBinary } = await import('./kernel/binfmt')
  const document = blank('重复照片')
  document.schemaVersion = 38
  const pixels = new Uint8Array(side * side * 4)
  let seed = 8066
  for (let i = 0; i < pixels.length; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    pixels[i] = seed >>> 24
  }
  const uri = 'data:image/png;base64,' + Buffer.from(encodePngFromRgba(pixels, side, side)).toString('base64')
  for (let i = 0; i < count; i++) {
    const layer = node('rectangle', i * 12, 0, 10, 10)
    const value = { ...paint('#ffffff', 'image'), image: uri }
    if (i % 2) layer.strokes = [{ ...stroke(), paint: value }]
    else layer.fills = [value]
    document.nodes[layer.id] = layer
    document.pages[0].children.push(layer.id)
  }
  const decoded = validateDocument(decodeDocumentBinary(encodeDocumentBinary(document)))
  const retained = heapSampler()
  const start = await retained()
  const result = await transfer(decoded, streamed ? count : 0)
  if (!streamed) {
    // The direct wire has its own storage until the first edit. Measure
    // only the published rows once that independent copy is released.
    expect(result.validatedJson === JSON.stringify(decoded)).toBe(true)
    result.validatedJson = ''
  }
  const received = await retained()
  const layers = result.document.pages[0].children.map(key => result.document.nodes[key])
  // Image consumers inspect the URI after delivery. Equal payloads must
  // not turn into a separate flattened string per paint on first use.
  for (const [i, layer] of layers.entries()) {
    expect(immutableDocument(layer)).toBe(true)
    expect(image(layer, i)?.startsWith('data:image/png;base64,')).toBe(true)
    expect(image(layer, i) === uri).toBe(true)
  }
  const inspected = await retained()
  expect(layers[0].fills[0]).not.toBe(layers[2].fills[0])
  if (streamed) expect(result.validatedJson === JSON.stringify(decoded)).toBe(true)
  else expect(JSON.stringify(result.document) === JSON.stringify(decoded)).toBe(true)
  const budget = streamed ? uri.length * 3 : uri.length * count * 0.2
  expect(received - start).toBeLessThan(budget)
  expect(inspected - start).toBeLessThan(budget)
})

test.each([size, 64 * 1024])('#8067 repeated images retain each MIME type, override, and late payload edit despite identical hints (%i)', async size => {
  const document = blank('Independent paints')
  const count = 10
  const data = 'A'.repeat(size - 4)
  const originals = []
  for (let i = 0; i < count; i++) {
    const layer = row(i, '', 0)
    const fields = layer.instance?.overrides.$root ?? layer
    const value = i % 2 ? (fields.strokes as DesignNode['strokes'])[0].paint : (fields.fills as Paint[])[0]
    // The MIME type, first block, middle and final bytes must all survive.
    const mime = i % 3 === 1 ? 'gif' : 'png'
    const payload = i === 2 ? 'B' + data.slice(1)
      : i === 3 ? data.slice(0, size / 2) + 'C' + data.slice(size / 2 + 1) : data
    value.image = 'data:image/' + mime + ';base64,' + payload + (i === 5 ? 'AAAB' : 'AAAA')
    originals.push(value.image)
    document.nodes[layer.id] = layer
    document.pages[0].children.push(layer.id)
  }
  const result = await transfer(document, size === 64 * 1024 ? 0 : count)
  for (let i = 0; i < count; i++) {
    expect(image(result.document.nodes[id(i)], i) === originals[i]).toBe(true)
  }
  expect(result.validatedJson === JSON.stringify(document)).toBe(true)
})

test.each([
  { size: 64 * 1024, count: 288, streamed: false, variants: 2 },
  { size: 1024 * 1024, count: 18, streamed: true, variants: 2 },
  { size: 64 * 1024, count: 288, streamed: false, variants: 4 },
  { size: 1024 * 1024, count: 24, streamed: true, variants: 4 },
])('#8066/#8067 alternating images with a shared prefix retain $variants exact payloads (streamed: $streamed)', async ({ size, count, streamed, variants }) => {
  const document = blank('Alternating images')
  // Two versions differing by a single late byte, or four equal-size
  // panels with the same header and distinct interior bands.
  const originals = variants === 2
    ? ['B', 'C'].map(byte => 'data:image/png;base64,' + 'A'.repeat(size * 3 / 4) + byte + 'A'.repeat(size / 4 - 1))
    : ['B', 'C', 'D', 'E'].map(byte => 'data:image/png;base64,' + 'A'.repeat(size / 2 - 128)
      + byte.repeat(256) + 'A'.repeat(size / 2 - 128))
  for (let i = 0; i < count; i++) {
    const layer = row(i, '', 0)
    const fields = layer.instance?.overrides.$root ?? layer
    const value = i % 2 ? (fields.strokes as DesignNode['strokes'])[0].paint : (fields.fills as Paint[])[0]
    value.image = originals[i % variants]
    document.nodes[layer.id] = layer
    document.pages[0].children.push(layer.id)
  }
  // Flatten the source ropes before measuring only the receiving side.
  for (const original of originals) expect(original.endsWith('AAAA')).toBe(true)
  const heap = heapSampler()
  const start = await heap()
  const result = await transfer(document, streamed ? count : 0)
  if (!streamed) {
    // Discard only the separate direct wire. Streamed replies retain both
    // their validated text and the published rows throughout the measurement.
    expect(result.validatedJson === JSON.stringify(document)).toBe(true)
    result.validatedJson = ''
  }
  const received = await heap() - start
  for (let i = 0; i < count; i++) {
    expect(image(result.document.nodes[id(i)], i) === originals[i % variants]).toBe(true)
  }
  const inspected = await heap() - start
  if (streamed) expect(result.validatedJson === JSON.stringify(document)).toBe(true)
  else expect(JSON.stringify(result.document) === JSON.stringify(document)).toBe(true)
  expect(Math.max(received, inspected)).toBeLessThan(6 * 1024 * 1024)
})
