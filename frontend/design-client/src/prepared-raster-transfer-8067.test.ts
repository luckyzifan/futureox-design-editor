import { afterEach, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { immutableDocument } from './immutable-document'
import { blank, node, paint, stroke, validateDocument, type DesignDocument } from './model'
import { postPrepared, receivePrepared } from './prepared-node-transfer'
import { installTestGlobals } from './test-dom'

const limit = 320 * 1024
const key = (n: number) => 'fd-raster:00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const uri = (size: number, letter = 'A') => 'data:image/png;base64,' + letter.repeat(size)
afterEach(() => vi.unstubAllGlobals())

function send(source: DesignDocument) {
  const postMessage = vi.fn()
  installTestGlobals({ self: { postMessage } })
  const validatedJson = JSON.stringify(source)
  postPrepared({ document: source, validatedJson }, prepared => ({ prepared }))
  const [reply, options] = postMessage.mock.calls[0]
  return structuredClone(reply, options)
}

function rows(count: number) {
  const doc = blank('FD 回读')
  const shape = node('rectangle')
  for (let i = 0; i < count; i++) {
    const id = 'row-' + i
    doc.nodes[id] = { ...shape, id }
    doc.pages[0].children.push(id)
  }
  return doc
}

test.each([0, 3, 2556])('#8067 shared raster table travels separately from the validated header (%i rows)', async count => {
  const source = rows(count)
  const table = { [key(1)]: uri(184320), [key(2)]: uri(184320, 'B'), [key(3)]: uri(65536, 'C') }
  source.designSystem = { ...emptySystem(), rasterAssets: table }
  if (count) source.nodes['row-0'].fills = [{ ...paint('#ffffff', 'image'), image: key(1) }]
  const json = JSON.stringify(source)
  const reply = send(source)
  try {
    expect(reply.kind).toBe('prepared-rows')
    const { header, stream } = reply
    const doc: DesignDocument = header.prepared.document
    expect(header.prepared.validatedJson === json).toBe(true)
    expect(Object.keys(doc.designSystem!.rasterAssets!)).toEqual([])
    expect(Object.keys(doc.nodes)).toEqual([])
    const payloads: number[] = []
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (data.rasters) payloads.push(Object.values<string>(data.rasters).reduce((n, value) => n + value.length, 0))
    })
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header.prepared, resolve, reject))
    expect(payloads.length).toBeGreaterThan(1)
    expect(Math.max(...payloads)).toBeLessThanOrEqual(limit)
    expect(JSON.stringify(doc) === json).toBe(true)
    expect(JSON.stringify(source) === json).toBe(true)
    expect(doc.designSystem!.rasterAssets).not.toBe(table)
    if (count) expect(immutableDocument(doc.nodes['row-0'])).toBe(true)
  } finally { reply.stream?.port.close() }
})

test.each([4, 2556])('#8067 concentrated image fills and strokes do not pile up in a single clone (%i rows)', async count => {
  const source = rows(count)
  const heavy = [200 * 1024, 190 * 1024, 2 * limit, 180 * 1024]
  heavy.forEach((size, i) => {
    const image = { ...paint('#ffffff', 'image'), image: uri(size) }
    const row = source.nodes['row-' + i]
    if (i % 2) row.strokes = [{ ...stroke(), paint: image }]
    else row.fills = [image]
  })
  const reply = send(source)
  try {
    expect(reply.kind).toBe('prepared-rows')
    const { header, stream } = reply
    const blocks: string[][] = []
    stream.port.addEventListener('message', ({ data }: MessageEvent) => blocks.push(Object.keys(data.block)))
    const doc: DesignDocument = header.prepared.document
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header.prepared, resolve, reject))
    expect(blocks.map(ids => ids.filter(id => heavy.some((_, i) => id === 'row-' + i)).length).filter(Boolean)).toEqual([1, 1, 1, 1])
    expect(blocks.find(ids => ids.includes('row-2'))).toEqual(['row-2'])
    expect(JSON.stringify(doc) === JSON.stringify(source)).toBe(true)
  } finally { reply.stream?.port.close() }
})

test('a small raster and a small graph keep the one-message path', () => {
  const doc = rows(2)
  doc.designSystem = { ...emptySystem(), rasterAssets: { [key(1)]: uri(8192) } }
  const reply = send(doc)
  expect(reply.kind).toBeUndefined()
  expect(reply.prepared.document).toEqual(doc)
})

test.each(['duplicate', 'remote', 'wrong phase', 'mixed', 'cancel', 'bad node'])(
  '#8067 raster transfer remains private on %s', async mode => {
    const doc = blank()
    doc.designSystem = { ...emptySystem(), rasterAssets: {} }
    const { port1, port2 } = new MessageChannel()
    const complete = vi.fn(), reject = vi.fn()
    const close = receivePrepared({ port: port1, nodeCount: 1, rasterCount: 2 }, { document: doc, validatedJson: '{}' }, complete, reject)
    const credit = () => new Promise<number>(resolve => { port2.onmessage = event => resolve(event.data) })
    try {
      expect(await credit()).toBe(0)
      port2.postMessage({ offset: 0, rasters: { [key(1)]: uri(16) } })
      expect(await credit()).toBe(1)
      expect(doc.designSystem.rasterAssets).toEqual({})
      if (mode === 'cancel') close()
      const id = mode === 'duplicate' ? key(1) : key(2)
      const rasters = { [id]: mode === 'remote' ? 'https://invalid.example/asset' : uri(16) }
      const block = { n: { ...node('rectangle'), id: 'n' } }
      port2.postMessage({
        offset: 1,
        ...(mode !== 'wrong phase' ? { rasters } : {}),
        ...(mode === 'mixed' || mode === 'wrong phase' ? { block } : {}),
      })
      if (mode === 'bad node') {
        expect(await credit()).toBe(2)
        expect(doc.designSystem.rasterAssets).toEqual({})
        port2.postMessage({ offset: 2, block: { wrong: block.n } })
      }
      if (mode === 'cancel') expect(reject).not.toHaveBeenCalled()
      else await vi.waitFor(() => expect(reject).toHaveBeenCalledOnce())
      expect(complete).not.toHaveBeenCalled()
      expect(doc.nodes).toEqual({})
      expect(doc.designSystem.rasterAssets).toEqual({})
    } finally { close(); port2.close() }
  },
)

test('#8067 a binary FD round trip and the prepared transfer keep the rendered raster intact', async () => {
  const { encodePngFromRgba } = await import('./animation-export')
  const { encodeDocumentBinary, decodeDocumentBinary } = await import('./kernel/binfmt')
  const { VectorEngine } = await import('./generated/design-kernel/design_kernel')
  const pixels = new Uint8Array(288 * 288 * 4)
  let state = 113
  for (let i = 0; i < pixels.length; i++) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    pixels[i] = i % 4 === 3 ? 255 : state >>> 24
  }
  const image = 'data:image/png;base64,' + Buffer.from(encodePngFromRgba(pixels, 288, 288)).toString('base64')
  expect(image.length).toBeGreaterThan(limit)
  const doc = blank()
  doc.schemaVersion = 28
  doc.designSystem = { ...emptySystem(), rasterAssets: { [key(1)]: image } }
  const box = node('rectangle', 0, 0, 8, 8)
  box.fills = [{ ...paint('#ffffff', 'image'), image: key(1) }]
  doc.nodes[box.id] = box
  doc.pages[0].children.push(box.id)
  const fd = encodeDocumentBinary(validateDocument(doc))
  const decoded = validateDocument(decodeDocumentBinary(fd))
  const { header, stream } = send(decoded)
  const received = header.prepared.document as DesignDocument
  await new Promise<void>((resolve, reject) => receivePrepared(stream, header.prepared, resolve, reject))
  expect(JSON.stringify(received) === header.prepared.validatedJson).toBe(true)
  const engine = new VectorEngine()
  const render = (d: DesignDocument) => {
    engine.load_document(JSON.stringify(d))
    return engine.render_rgba(JSON.stringify({
      pageId: d.pages[0].id, width: 8, height: 8, view: { x: 0, y: 0, zoom: 1 }, transparent: true,
    }))
  }
  try {
    const expected = render(doc)
    expect(expected[3]).toBe(255)
    expect(render(received)).toEqual(expected)
  } finally { engine.free() }
})

test('#8067 the FD worker restores exact large JSON once and never stages an incomplete header', async () => {
  const { importPreparedDesignInWorker } = await import('./import-file-worker')
  const doc = rows(2)
  doc.rasterProfile = 'analytic'
  doc.designSystem = { ...emptySystem(), rasterAssets: {
    [key(1)]: uri(16 * 1024 * 1024), [key(2)]: uri(16 * 1024 * 1024, 'B'),
  } }
  const runtime = {
    build: { sourceSha256: 'a'.repeat(64), wasmInputSha256: 'b'.repeat(64) },
    wasmSha256: 'b'.repeat(64), fontSha256: 'c'.repeat(64),
  }
  const validatedJson = ' \n' + JSON.stringify(doc) + '\n'
  const postMessage = vi.fn()
  class Worker {
    onmessage?: (event: { data: unknown }) => void
    postMessage = vi.fn()
    terminate = vi.fn()
    constructor() { worker = this }
  }
  let worker!: Worker
  installTestGlobals({ self: { postMessage }, Worker })
  postPrepared({ document: doc, validatedJson, warnings: [], runtime }, prepared => ({ prepared }))
  const [message, options] = postMessage.mock.calls[0]
  const reply = structuredClone(message, options)
  const stage = vi.fn()
  const promise = importPreparedDesignInWorker(new File(['x'], 'reopen.fd'), 'fd', runtime, new AbortController().signal, undefined, stage)
  expect(reply.header.prepared.validatedJson.length).toBe(0)
  expect(reply.stream.wire.length).toBe(validatedJson.length)
  expect(reply.stream.wire.parts.join('').length).toBeLessThan(64 * 1024)
  worker.onmessage!({ data: reply })
  const restored = await promise
  expect(restored.validatedJson === validatedJson).toBe(true)
  expect(restored.document.designSystem!.rasterAssets![key(2)] === doc.designSystem.rasterAssets![key(2)]).toBe(true)
  expect(stage).not.toHaveBeenCalled()
  expect(worker.terminate).toHaveBeenCalledOnce()
})

test.each(['length', 'order', 'boundary'])('#8067 mismatched wire %s cannot publish a partial result', async mode => {
  const document = blank()
  document.designSystem = { ...emptySystem(), rasterAssets: {} }
  const prepared = { document, validatedJson: '' }
  const { port1, port2 } = new MessageChannel()
  const wire = {
    length: 32 * 1024 * 1024 + 1,
    parts: ['{"' + key(mode === 'order' ? 2 : 1) + '":"', mode === 'boundary' ? '}' : '"}'],
  }
  const complete = vi.fn(), reject = vi.fn()
  const close = receivePrepared({ port: port1, nodeCount: 0, rasterCount: 1, wire }, prepared, complete, reject)
  try {
    port2.postMessage({ offset: 0, rasters: { [key(1)]: uri(16) } })
    await vi.waitFor(() => expect(reject).toHaveBeenCalledOnce())
    expect(complete).not.toHaveBeenCalled()
    expect(document.designSystem.rasterAssets).toEqual({})
    expect(prepared.validatedJson).toBe('')
  } finally { close(); port2.close() }
})
