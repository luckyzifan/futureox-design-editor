import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, test, vi } from 'vitest'
import * as embeddedRaster from './embedded-raster'
import { emptySystem } from './design-system'
import { freezeTrustedJsonDocumentInTasks, immutableDocument } from './immutable-document'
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
  postMessage.mockClear() // Release the slices of the original JSON held by the spy.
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

test.each([0, 2])('#8067 individual raster URIs respect the block budget with %i nodes', async count => {
  const source = rows(count)
  const atLimit = uri(limit - uri(0).length)
  const large = uri(3 * limit, 'B')
  const table = { [key(1)]: atLimit, [key(2)]: large, [key(3)]: uri(limit, 'C'), [key(4)]: uri(64) }
  source.designSystem = { ...emptySystem(), rasterAssets: table }
  if (count) source.nodes['row-0'].fills = [{ ...paint('#ffffff', 'image'), image: key(2) }]
  const { header, stream } = send(source)
  const sizes: number[] = [], chunks: number[] = []
  const validate = vi.spyOn(embeddedRaster, 'isEmbeddedRasterUri')
  stream.port.addEventListener('message', ({ data }: MessageEvent) => {
    if (data.rasters) sizes.push(Object.values<string>(data.rasters).reduce((sum, value) => sum + value.length, 0))
    if (data.rasterChunk) {
      const { bytes } = data.rasterChunk
      chunks.push(bytes instanceof Uint8Array ? bytes.buffer.byteLength : -1)
    }
  })
  try {
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header.prepared, resolve, reject))
    expect(Math.max(...sizes, ...chunks)).toBeLessThanOrEqual(limit)
    expect(validate.mock.calls.map(([value]) => value.length)).toEqual([limit, limit, limit, table[key(4)].length])
    expect(sizes).toEqual([limit, table[key(4)].length])
    expect(chunks).toEqual([limit, limit, limit, uri(0).length, limit, uri(0).length])
    expect(header.prepared.document.designSystem.rasterAssets).toEqual(table)
    expect(JSON.stringify(header.prepared.document) === JSON.stringify(source)).toBe(true)
  } finally { validate.mockRestore(); stream.port.close() }
})

test.each(['cancel', 'wrong key', 'repeat', 'size changed', 'short', 'long', 'wrong offset',
  'remote', 'bad byte', 'bad alphabet', 'non-ASCII', 'oversized backing', 'over budget', 'mixed', 'early row', 'direct'])(
  '#8066/#8067 a partial image cannot escape on %s', async mode => {
    const doc = rows(0)
    doc.designSystem = { ...emptySystem(), rasterAssets: {} }
    const prepared = { document: doc, validatedJson: '{}' }
    const { port1, port2 } = new MessageChannel()
    const complete = vi.fn(), reject = vi.fn()
    const close = receivePrepared({ port: port1, nodeCount: 0, rasterCount: 1 }, prepared, complete, reject)
    const credit = () => new Promise(resolve => { port2.onmessage = event => resolve(event.data) })
    try {
      expect(await credit()).toBe(0)
      const prefix = mode === 'remote' ? 'https://invalid.example/' : uri(0)
      const bytes = new TextEncoder().encode(prefix.padEnd(limit, 'A'))
      const start = { key: key(1), length: limit + 8, at: 0, bytes }
      port2.postMessage({ offset: 0, rasterChunk: start })
      const returned = await credit() as { buffer: ArrayBuffer }
      expect(returned).toEqual({ offset: 0, at: limit, buffer: expect.any(ArrayBuffer) })
      expect(returned.buffer.byteLength).toBe(limit)
      expect(doc.designSystem.rasterAssets).toEqual({})
      expect(complete).not.toHaveBeenCalled()
      if (mode === 'cancel') close()
      const tail = new Uint8Array(mode === 'short' ? 7 : mode === 'long' ? 9 : 8).fill(65)
      if (mode === 'bad byte') tail[0] = 255
      if (mode === 'bad alphabet') tail[5] = 58
      if (mode === 'non-ASCII') tail.set([195, 169])
      const rasterChunk = {
        key: key(mode === 'wrong key' ? 2 : 1),
        length: mode === 'over budget' ? 2 ** 32 : mode === 'size changed' ? limit + 9 : start.length,
        at: mode === 'repeat' ? 0 : limit,
        bytes: mode === 'oversized backing' ? new Uint8Array(limit).fill(65).subarray(0, 8) : tail,
      }
      port2.postMessage({
        offset: mode === 'wrong offset' ? 1 : 0,
        ...(mode === 'early row' ? { block: {} } : mode === 'direct' ? { rasters: { [key(1)]: uri(8) } } : { rasterChunk }),
        ...(mode === 'mixed' ? { rasters: {} } : {}),
      })
      if (mode === 'cancel') expect(reject).not.toHaveBeenCalled()
      else await vi.waitFor(() => expect(reject).toHaveBeenCalledOnce())
      expect(complete).not.toHaveBeenCalled()
      expect(doc.designSystem.rasterAssets).toEqual({})
      expect(prepared.validatedJson).toBe('{}')
    } finally { close(); port2.close() }
  },
)

test.each(['repeat', 'missing buffer', 'oversized buffer', 'short buffer'])(
  '#8067 invalid credit cannot advance a partially sent raster (%s)', async mode => {
    const doc = rows(1)
    doc.designSystem = { ...emptySystem(), rasterAssets: { [key(1)]: uri(2 * limit) } }
    const { stream } = send(doc)
    const { port } = stream
    const next = () => new Promise<{ rasterChunk?: { at: number } } | null>(resolve => {
      port.onmessage = (event: MessageEvent) => resolve(event.data)
    })
    try {
      port.postMessage(0)
      expect((await next())?.rasterChunk?.at).toBe(0)
      const buffer = mode === 'missing buffer' ? undefined : new ArrayBuffer(limit + (mode === 'short buffer' ? -1 : 1))
      port.postMessage(mode === 'repeat' ? 0 : { offset: 0, at: limit, buffer })
      expect(await next()).toBeNull()
    } finally { port.close() }
  },
)

test('#8067 an invalid middle slice rejects without waiting for the rest of a large image', async () => {
  const doc = rows(0)
  doc.designSystem = { ...emptySystem(), rasterAssets: {} }
  const { port1, port2 } = new MessageChannel()
  const complete = vi.fn(), reject = vi.fn()
  const close = receivePrepared({ port: port1, nodeCount: 0, rasterCount: 1 }, { document: doc, validatedJson: '{}' }, complete, reject)
  const credit = () => new Promise(resolve => { port2.onmessage = event => resolve(event.data) })
  try {
    expect(await credit()).toBe(0)
    const sendPiece = (at: number, prefix: string) => port2.postMessage({ offset: 0, rasterChunk: {
      key: key(1), length: 3 * limit, at, bytes: new TextEncoder().encode(prefix.padEnd(limit, 'A')),
    } })
    sendPiece(0, uri(0))
    expect(await credit()).toMatchObject({ offset: 0, at: limit })
    sendPiece(limit, uri(0))
    await vi.waitFor(() => expect(reject).toHaveBeenCalledOnce(), { timeout: 350 })
    expect(complete).not.toHaveBeenCalled()
    expect(doc.designSystem.rasterAssets).toEqual({})
  } finally { close(); port2.close() }
})

const reopenModes = ['same', 'first', 'middle', 'last', 'longer', 'shorter', 'different key', 'mutable', 'invalid']
test.each(reopenModes.flatMap(mode => [180 * 1024, 3 * limit].map(size => ({ mode, size }))))(
  '#8067 a reopened raster is always the exact incoming image ($mode, $size bytes)', async ({ mode, size }) => {
    // Cross the direct-clone limit even when both images fit individual blocks.
    const stable = uri(180 * 1024, 'C')
    async function transfer(id: string, value: string) {
      const source = rows(0)
      source.designSystem = { ...emptySystem(), rasterAssets: { [id]: value, [key(3)]: stable } }
      const { header, stream } = send(source)
      try {
        await new Promise<void>((resolve, reject) => receivePrepared(stream, header.prepared, resolve, reject))
        expect(JSON.stringify(header.prepared.document) === header.prepared.validatedJson).toBe(true)
        return header.prepared.document.designSystem.rasterAssets as Record<string, string>
      } finally { stream.port.close() }
    }
    const original = uri(size)
    const table = await transfer(key(1), original)
    if (mode === 'mutable') {
      Object.defineProperty(table, key(1), { get() { throw Error('unexpected read') } })
    } else {
      await freezeTrustedJsonDocumentInTasks(table, () => true)
      expect(immutableDocument(table)).toBe(true)
    }
    if (mode === 'invalid') {
      await expect(transfer(key(1), original.slice(0, -1) + '!')).rejects.toThrow('文档准备分批响应无效')
      expect(table[key(1)] === original).toBe(true)
      return
    }
    const id = mode === 'different key' ? key(2) : key(1)
    const at = mode === 'first' ? 64 : mode === 'middle' ? Math.min(limit, size / 2) : original.length - 1
    const value = mode === 'longer' ? original + 'AAAA' : mode === 'shorter' ? original.slice(0, -4)
      : ['same', 'mutable', 'different key'].includes(mode) ? original : original.slice(0, at) + 'B' + original.slice(at + 1)
    const incoming = await transfer(id, value)
    expect(incoming === table).toBe(false)
    expect(incoming[id] === value).toBe(true)
    expect(incoming[key(3)] === stable).toBe(true)
    if (mode !== 'mutable') expect(table[key(1)] === original).toBe(true)
  },
)

function heapSampler() {
  const gc = (globalThis as { gc?: () => void }).gc ?? (() => {
    setFlagsFromString('--expose_gc')
    try { return runInNewContext('gc') as () => void }
    finally { setFlagsFromString('--no-expose_gc') }
  })()
  return async () => {
    // End the WeakRef keep-alive job and allow the last port message to drain.
    for (let i = 0; i < 2; i++) {
      await new Promise(resolve => setTimeout(resolve, 0))
      gc()
    }
    return process.memoryUsage().heapUsed
  }
}

test.each([
  { count: 18, mixed: 'none' },
  { count: 72, mixed: 'none' },
  { count: 72, mixed: 'archive' },
  { count: 18, mixed: 'archive' },
  { count: 18, mixed: 'inline' },
  { count: 18, mixed: 'partial' },
])('#8067 distinct raster keys share exact URIs within one FD ($count keys, companion: $mixed)', async ({ count, mixed }) => {
  const size = 18 * 1024 * 1024 / count
  // A third entry has the first image's payload but a different MIME type.
  // For the partial case, the second 320 KiB credit crosses a 512 KiB
  // source boundary. Only its first slice matches the inline image.
  const inline = mixed === 'inline' || mixed === 'partial'
  const image = (i: number) => {
    const value = uri(size - 4) + (i % 2 ? 'Aw==' : 'Ag==')
    return mixed === 'partial' && i % 2 ? value.slice(0, 600000) + 'D' + value.slice(600001) : value
  }
  const companion = () => mixed === 'partial' ? image(0) : uri(size - 4) + 'AQ=='
  const gif = () => image(0).replace('image/png', 'image/gif')
  async function open() {
    const source = rows(count + 1)
    const assets: Record<string, string> = {}
    for (let i = 0; i <= count; i++) {
      assets[key(i)] = i === count ? gif() : image(i)
      source.nodes['row-' + i].fills = [{ ...paint('#ffffff', 'image'), image: key(i) }]
    }
    source.designSystem = { ...emptySystem(), rasterAssets: assets }
    // The archive misses immediately, while the inline images exercise
    // complete matches and mismatches in the middle or final credit.
    if (mixed === 'archive') {
      source.designSystem.sketchContainers = { sketchAssetImageBytes: { 'images/other.png': 'B'.repeat(size) } }
    } else if (inline) {
      const value = companion()
      for (let i = 0; i < count; i++) {
        source.nodes['row-' + i].fills.push({ ...paint('#ffffff', 'image'), image: value })
      }
    }
    const { header, stream } = send(source)
    try {
      if (inline) {
        expect(stream.text.fragments).toHaveLength(count + 2)
        expect(stream.inlineImages).toHaveLength(count)
      } else {
        expect(stream.wire.parts).toHaveLength(count + 2)
        expect(stream.inlineImages).toBeUndefined()
      }
      expect(stream.sketchImages).toBeUndefined()
      await new Promise<void>((ok, fail) => receivePrepared(stream, header.prepared, ok, fail))
      expect(header.prepared.validatedJson === JSON.stringify(source)).toBe(true)
      return header.prepared.document as DesignDocument
    } finally { stream.port.close() }
  }

  const retained = heapSampler()
  const baseline = await retained()
  const doc = await open()
  const initial = await retained()
  for (let i = 0; i <= count; i++) {
    expect(doc.nodes['row-' + i].fills[0].image).toBe(key(i))
    expect(doc.designSystem!.rasterAssets![key(i)] === (i === count ? gif() : image(i))).toBe(true)
  }
  if (mixed === 'archive') {
    const archive = doc.designSystem?.sketchContainers?.sketchAssetImageBytes as Record<string, string>
    expect(archive['images/other.png'] === 'B'.repeat(size)).toBe(true)
  } else if (inline) {
    const value = companion()
    for (let i = 0; i < count; i++) expect(doc.nodes['row-' + i].fills[1].image === value).toBe(true)
  }
  // Reading every string may flatten ropes. Keep the document alive across both samples.
  const inspected = await retained()
  expect(Object.keys(doc.designSystem!.rasterAssets!)).toHaveLength(count + 1)
  const budget = (mixed === 'none' ? 3 : 4) * size + 4 * 1024 * 1024
  expect.soft(initial - baseline).toBeLessThan(budget)
  expect(inspected - baseline).toBeLessThan(budget)
})

test('#8067 a changed raster does not retain the entire old image through a matching prefix', async () => {
  const retained = heapSampler()
  const size = 60 * limit
  const value = (letter: string) => uri(limit) + letter + 'A'.repeat(size - limit - 1)
  async function open(letter: string) {
    const source = rows(0)
    source.designSystem = { ...emptySystem(), rasterAssets: { [key(1)]: value(letter) } }
    const { header, stream } = send(source)
    try {
      expect(stream.wire.parts).toHaveLength(2)
      await new Promise<void>((resolve, reject) => receivePrepared(stream, header.prepared, resolve, reject))
      const table = header.prepared.document.designSystem.rasterAssets as Record<string, string>
      await freezeTrustedJsonDocumentInTasks(table, () => true)
      return table
    } finally { stream.port.close() }
  }

  const baseline = await retained()
  async function replace() {
    const original = await open('A')
    const copy = await open('A')
    const shared = await retained()
    const changed = await open('B')
    expect(original[key(1)] === copy[key(1)]).toBe(true)
    expect(shared - baseline).toBeLessThan(size * 1.3)
    return { closed: new WeakRef(copy), changed }
  }
  const { closed, changed } = await replace()
  const remaining = await retained()
  // Inspect the string only after GC. Flattening the rope would release
  // any backing store kept alive by a slice from the old document.
  expect(closed.deref() === undefined).toBe(true)
  expect(changed[key(1)] === value('B')).toBe(true)
  expect(remaining - baseline).toBeLessThan(size * 1.3)
})

test.each(['resume', 'cancel', 'unsolicited'])('#8067 withhold raster credits during prefix recovery (%s)', async mode => {
  const original = rows(0)
  original.designSystem = { ...emptySystem(), rasterAssets: { [key(1)]: uri(7 * limit) } }
  const first = send(original)
  await new Promise<void>((ok, fail) => receivePrepared(first.stream, first.header.prepared, ok, fail))
  first.stream.port.close()
  const prior = first.header.prepared.document.designSystem.rasterAssets
  await freezeTrustedJsonDocumentInTasks(prior, () => true)

  const changed = rows(0)
  changed.designSystem = { ...emptySystem(), rasterAssets: {
    [key(1)]: uri(5 * limit) + 'B' + 'A'.repeat(2 * limit - 1),
  } }
  const { stream, header } = send(changed)
  const complete = vi.fn(), reject = vi.fn()
  const credit = vi.spyOn(stream.port, 'postMessage')
  let pause!: () => void, resume!: () => void
  const paused = new Promise<void>(ok => { pause = ok })
  const resumed = new Promise<void>(ok => { resume = ok })
  installTestGlobals({ scheduler: { yield: () => { pause(); return resumed } } })
  const close = receivePrepared(stream, header.prepared, complete, reject)
  try {
    await paused
    expect(credit).toHaveBeenCalledTimes(6)
    if (mode === 'cancel') close()
    else if (mode === 'unsolicited') {
      // Duplicate an otherwise valid continuation while its credit is withheld.
      const bytes = new Uint8Array(limit).fill(65)
      const rasterChunk = { key: key(1), length: uri(7 * limit).length, at: 5 * limit, bytes }
      stream.port.dispatchEvent(new MessageEvent('message', { data: { offset: 0, rasterChunk } }))
      expect(bytes.buffer.byteLength).toBe(0)
    }
    resume()
    if (mode === 'resume') {
      await vi.waitFor(() => expect(complete).toHaveBeenCalledOnce())
      expect(reject).not.toHaveBeenCalled()
      expect(credit).toHaveBeenCalledTimes(8)
      expect(header.prepared.validatedJson === JSON.stringify(changed)).toBe(true)
      expect(header.prepared.document.designSystem.rasterAssets[key(1)] === changed.designSystem.rasterAssets![key(1)]).toBe(true)
      return
    }
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(credit).toHaveBeenCalledTimes(6)
    expect(reject).toHaveBeenCalledTimes(mode === 'cancel' ? 0 : 1)
    expect(complete).not.toHaveBeenCalled()
    expect(header.prepared.document.designSystem.rasterAssets).toEqual({})
    expect(prior[key(1)] === uri(7 * limit)).toBe(true)
  } finally { resume(); close(); stream.port.close() }
})
