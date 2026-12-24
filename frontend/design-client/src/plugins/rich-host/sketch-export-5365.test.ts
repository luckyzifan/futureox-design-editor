import { installTestGlobals } from '../../test-dom'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { Editor } from '../../engine'
import { blank, node, paint, stroke } from '../../model'
import { VectorEngine, transcode_export_png } from '../../generated/design-kernel/design_kernel'
import type { KernelOptions } from '../../kernel/client'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

type WorkerRequest = { id: number; document?: string; options: KernelOptions; png: boolean; backend: string }
type Report = Record<string, unknown>

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]
const cleanup: Array<() => void | Promise<void>> = []
const workers: ProductCpuWorker[] = []
let defaultFont: Uint8Array
beforeAll(async () => { defaultFont = new Uint8Array(await readFile(new URL('../../../public/fonts/NotoSansSC.ttf', import.meta.url))) })
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  workers.splice(0).forEach(worker => worker.terminate())
  vi.unstubAllGlobals()
})
/** Only the Web Worker message/lifetime boundary is replaced. The product
 * exportImage/KernelClient code and real WASM CPU raster/transcoder run unchanged.
 * No browser, socket, GPU, DOM renderer or SVG rasterizer is used here. */
class ProductCpuWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  terminated = false
  constructor() { this.engine.load_font(defaultFont); workers.push(this) }
  postMessage(request: WorkerRequest) {
    if ('command' in request && request.command === 'wasm-module') {
      expect(request).toEqual({ command: 'wasm-module', wasmModule: expect.any(WebAssembly.Module) })
      return
    }
    queueMicrotask(() => {
      if (this.terminated) return
      try {
        if (!request.png || request.backend !== 'cpu' || !request.options.exportRegion) throw Error('Only the product CPU export path is allowed by this harness')
        if (request.document) this.engine.load_document(request.document)
        let bytes = this.engine.render_region_png(JSON.stringify({ pageId: request.options.pageId, ...request.options.exportRegion, rasterProfile: request.options.rasterProfile, colorOutput: request.options.colorOutput }))
        if (request.options.exportFormat) bytes = transcode_export_png(bytes, request.options.exportFormat, request.options.exportRegion.scale)
        this.onmessage?.({ data: { id: request.id, buffer: bytes.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' } })
      } catch (error) { this.onmessage?.({ data: { id: request.id, error: String(error) } }) }
    })
  }
  terminate() { if (!this.terminated) { this.terminated = true; this.engine.free() } }
}
const installWorker = () => installTestGlobals({ Worker: ProductCpuWorker })

function fixture(complex = false) {
  const doc = blank('Sketch export Buffer')
  const rect = {
    ...node('rectangle', 4, 4, 38, 27), name: 'Badge', fills: [paint('#d32e45')],
    ...(complex ? { strokes: [stroke('#111827', 2)] } : {}),
  }
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const ed = new Editor(doc)
  ed.select([rect.id])
  cleanup.push(() => ed.dispose())
  return ed
}

function frameFixture() {
  const doc = blank('Sketch artboard export')
  const frame = { ...node('frame', 437.5, 146.49, 120, 80), name: '画框', fills: [paint('#ffffff')] }
  const child = { ...node('rectangle', 10, 12, 25, 45), name: 'Red', fills: [paint('#ff0000')] }
  frame.children = [child.id]
  doc.nodes[frame.id] = frame
  doc.nodes[child.id] = child
  doc.pages[0].children = [frame.id]
  const ed = new Editor(doc)
  ed.select([frame.id])
  cleanup.push(() => ed.dispose())
  return ed
}

function complexFrameFixture() {
  const doc = blank('Sketch composed artboard export')
  const frame = { ...node('frame', 437.5, 146.49, 180, 120), name: '画框', fills: [paint('#ffffff')] }
  const red = { ...node('rectangle', 10, 12, 25, 45), name: 'Red', fills: [paint('#ff0000')], strokes: [stroke('#111827', 2)] }
  const label = { ...node('text', 48, 12, 80, 20), name: 'Label', text: 'Preview' }
  frame.children = [red.id, label.id]
  for (let i = 0; i < 66; i++) {
    const tick = { ...node('rectangle', 4 + i * 2, 90, 2, 12), name: `Tick ${i}` }
    frame.children.push(tick.id)
    doc.nodes[tick.id] = tick
  }
  doc.nodes[frame.id] = frame
  doc.nodes[red.id] = red
  doc.nodes[label.id] = label
  doc.pages[0].children = [frame.id]
  const ed = new Editor(doc)
  ed.select([frame.id])
  cleanup.push(() => ed.dispose())
  return ed
}

async function run(ed: Editor, source: string) {
  const bundle = buildSketchPluginBundle(
    { name: 'Sketch export fixture', identifier: 'local.sketch.export.buffer', commands: [{ identifier: 'run', name: 'Run', script: 'cmd.js', handler: 'onRun' }] },
    new Map([['cmd.js', `const sketch = require('sketch/dom'); function report(value) { const s = JSON.stringify(value); for (let n = 0; n < s.length; n += 220) console.log(s.slice(n, n + 220)) } ${source}`]]),
  )
  const before = ed.authoredDocument
  const result = await openPlugin(ed, bundle)
  try {
    // Exporting never writes the document.
    expect(ed.authoredDocument).toBe(before)
    expect(result.logs.length).toBeGreaterThan(0)
    return JSON.parse(result.logs.join('')) as Report
  } finally { result.close() }
}

const SELECTED = `const layer = sketch.getSelectedDocument().selectedLayers.layers[0]`

it('sketch.export(output:false) resolves to a Buffer with real base64 and fails closed when read synchronously (#5365)', async () => {
  installWorker()
  const r = await run(fixture(true), `
    async function onRun() {
      ${SELECTED}
      const image = sketch.export(layer, { formats: 'png', output: false })
      let syncToString
      try { syncToString = 'returned:' + image.toString('base64') } catch (error) { syncToString = 'threw:' + error.message }
      const buffer = await image
      const svg = await sketch.export(layer, { formats: 'svg', output: false })
      const pair = await sketch.export([layer, layer], { formats: 'png', output: false })
      report({
        thenType: typeof image.then,
        isPromise: image instanceof Promise,
        syncToString,
        isBuffer: Buffer.isBuffer(buffer),
        isUint8: buffer instanceof Uint8Array,
        length: buffer.length,
        firstBytes: Array.from(buffer.subarray(0, 8)),
        base64: buffer.toString('base64'),
        hostBase64: figma.base64Encode(buffer),
        hexHead: buffer.toString('hex', 0, 8),
        svgIsBuffer: Buffer.isBuffer(svg),
        svgHead: svg.toString('utf8').slice(0, 200),
        pair: pair.map(function (item) { return [Buffer.isBuffer(item), item.length] }),
      })
    }`)
  // The raster bytes come from the product CPU worker, so the single-node result is still
  // asynchronous: a native Promise rather than a synchronously usable Buffer.
  expect(r.thenType).toBe('function')
  expect(r.isPromise).toBe(true)
  // Using it as the synchronous Buffer Sketch returns is an explicit error, never "[object Promise]".
  expect(r.syncToString).toMatch(/^threw:unsupported_api: .*await the returned value before calling Buffer methods$/)
  expect(r.isBuffer).toBe(true)
  expect(r.isUint8).toBe(true)
  const bytes = Buffer.from(r.base64 as string, 'base64')
  expect([...bytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE)
  expect(r.firstBytes).toEqual(PNG_SIGNATURE)
  expect(r.hexHead).toBe('89504e470d0a1a0a')
  expect(r.length).toBe(bytes.length)
  // The guest Buffer encoding is byte-exact against the host binary bridge.
  expect(r.hostBase64).toBe(r.base64)
  expect(r.svgIsBuffer).toBe(true)
  expect(r.svgHead).toMatch(/^<svg\b/)
  expect(r.svgHead).not.toMatch(/^\d+(,\d+)+/)
  expect(r.pair).toEqual([[true, r.length], [true, r.length]])
})

it('exports simple rectangles and artboards synchronously as real PNG Buffers for legacy plugins (#6077)', async () => {
  const r = await run(fixture(), `
    function onRun() {
      ${SELECTED}
      const image = sketch.export(layer, { formats: 'png', output: false })
      const base64 = image.toString('base64')
      report({
        thenType: typeof image.then,
        isBuffer: Buffer.isBuffer(image),
        firstBytes: Array.from(image.subarray(0, 8)),
        width: image[16] * 16777216 + image[17] * 65536 + image[18] * 256 + image[19],
        height: image[20] * 16777216 + image[21] * 65536 + image[22] * 256 + image[23],
        base64Head: base64.slice(0, 24),
        hostBase64: figma.base64Encode(image),
        hexHead: image.toString('hex', 0, 8),
      })
    }`)
  expect(r).toEqual({
    thenType: 'undefined',
    isBuffer: true,
    firstBytes: PNG_SIGNATURE,
    width: 38,
    height: 27,
    base64Head: expect.stringMatching(/^iVBORw0KGgo/),
    hostBase64: expect.any(String),
    hexHead: '89504e470d0a1a0a',
  })
  const frame = await run(frameFixture(), `
    function onRun() {
      ${SELECTED}
      const image = sketch.export(layer, { formats: 'png', output: false, scales: '1x' })
      const doubled = sketch.export(layer, { formats: 'png', output: false, scales: '2x' })
      report({
        isBuffer: Buffer.isBuffer(image),
        firstBytes: Array.from(image.subarray(0, 8)),
        width: image[16] * 16777216 + image[17] * 65536 + image[18] * 256 + image[19],
        height: image[20] * 16777216 + image[21] * 65536 + image[22] * 256 + image[23],
        doubled: Buffer.isBuffer(doubled),
        doubledWidth: doubled[16] * 16777216 + doubled[17] * 65536 + doubled[18] * 256 + doubled[19],
        doubledHeight: doubled[20] * 16777216 + doubled[21] * 65536 + doubled[22] * 256 + doubled[23],
        base64Prefix: image.toString('base64').slice(0, 22),
      })
    }`)
  expect(frame).toMatchObject({
    isBuffer: true,
    firstBytes: PNG_SIGNATURE,
    width: 120,
    height: 80,
    doubled: true,
    doubledWidth: 240,
    doubledHeight: 160,
    base64Prefix: expect.stringMatching(/^iVBORw0KGgo/),
  })
})

it('exports composed frames with strokes, text and more than 64 nodes synchronously (#6077)', async () => {
  const frame = await run(complexFrameFixture(), `
    function onRun() {
      ${SELECTED}
      const image = sketch.export(layer, { formats: 'png', output: false })
      report({
        thenType: typeof image.then,
        isBuffer: Buffer.isBuffer(image),
        firstBytes: Array.from(image.subarray(0, 8)),
        width: image[16] * 16777216 + image[17] * 65536 + image[18] * 256 + image[19],
        height: image[20] * 16777216 + image[21] * 65536 + image[22] * 256 + image[23],
        base64Prefix: image.toString('base64').slice(0, 22),
      })
    }`)
  expect(frame).toMatchObject({
    thenType: 'undefined',
    isBuffer: true,
    firstBytes: PNG_SIGNATURE,
    width: 180,
    height: 120,
    base64Prefix: expect.stringMatching(/^iVBORw0KGgo/),
  })
})

it('keeps refusing asynchronous raster bytes for complex layers without the mounted product CPU worker', async () => {
  const r = await run(fixture(true), `
    async function onRun() {
      ${SELECTED}
      let outcome
      try { await sketch.export(layer, { formats: 'png', output: false }); outcome = { resolved: true } }
      catch (error) { outcome = { error: String(error.message) } }
      report(outcome)
    }`)
  expect(r).toEqual({ error: 'export_failed: Product CPU export requires the mounted renderer Worker runtime; no substitute image was generated' })
})

it('keeps logging a pending export harmless', async () => {
  installWorker()
  const result = await openPlugin(fixture(true), buildSketchPluginBundle(
    { name: 'Sketch export fixture', identifier: 'local.sketch.export.buffer', commands: [{ identifier: 'run', name: 'Run', script: 'cmd.js', handler: 'onRun' }] },
    new Map([['cmd.js', `
      const sketch = require('sketch/dom')
      async function onRun() {
        ${SELECTED}
        const image = sketch.export(layer, { formats: 'png', output: false })
        console.log('pending', image)
        await image
      }
    `]]),
  ))
  try {
    // Only data use of the pending export fails closed; inspecting it still formats.
    expect(result.logs).toEqual(['pending [object Promise]'])
  } finally { result.close() }
})
