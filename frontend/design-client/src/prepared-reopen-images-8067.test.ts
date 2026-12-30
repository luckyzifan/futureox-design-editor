import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest'
import { freezeOwnedDocument, immutableDocument } from './immutable-document'
import { blank, node, paint, stroke, type DesignNode, type Paint } from './model'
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
async function streamed(name: string, tail: string) {
  const document = blank(name)
  for (let j = 0; j < rows; j++) {
    const layer = row(j, tail, size)
    layer.name = '图像 ' + j
    document.nodes[layer.id] = layer
    document.pages[0].children.push(layer.id)
  }
  type Header = Parameters<typeof receivePrepared>[1]
  let reply!: { header: Header; stream: Parameters<typeof receivePrepared>[0] }
  installTestGlobals({ self: { postMessage(message: typeof reply, options: StructuredSerializeOptions) {
    reply = structuredClone(message, options)
  } } })
  try { postPrepared({ document, validatedJson: JSON.stringify(document) }, value => value) }
  finally { vi.unstubAllGlobals() }
  const { header, stream } = reply
  try {
    expect(stream.inlineImages).toHaveLength(rows)
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    return header
  } finally { stream.port.close() }
}

test('#8067 reopening multi-block paints shares exact image strings across the model and validated text', async () => {
  const retained = heapSampler()
  const original = await streamed('source', 'AAAA')
  expect(freezeOwnedDocument(original.document)).toBe(true)
  const start = await retained()
  const copy = await streamed('copy', 'AAAA')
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
