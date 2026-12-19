import { hydrateDocumentValue, parseDocumentJson } from './document-compact-json'
import { strToU8, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { import_sketch_document, import_sketch_json, VectorEngine } from './generated/design-kernel/design_kernel'
import { PreparationChannel } from './kernel/preparation-channel'
import { RenderKernel } from './kernel/render-kernel'

// 2×1 RGBA16 PNG. The adjacent red samples differ only below the 8-bit
// boundary, so truncation would collapse them.
const PNG16 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABEAYAAACksqPJAAAAAXNSR0IArs4c6QAAABVJREFUeJxjaGBwYFBg+P+/gRFCAwApAgW+o0oiTwAAAABJRU5ErkJggg=='

function archive(colorSpace: number) {
  const page = {
    _class: 'page', do_objectID: 'p', name: 'Page',
    layers: [{
      _class: 'bitmap', do_objectID: 'bitmap', name: 'Bitmap',
      frame: { x: 0, y: 0, width: 2, height: 1 },
      image: { _class: 'MSJSONFileReference', _ref_class: 'MSImageData', _ref: 'images/precision.png' },
    }],
  }
  return zipSync({
    'meta.json': strToU8(JSON.stringify({ version: 188 })),
    'document.json': strToU8(JSON.stringify({
      _class: 'document', colorSpace,
      pages: [{ _class: 'MSJSONFileReference', _ref: 'pages/p' }],
    })),
    'pages/p.json': strToU8(JSON.stringify(page)),
    'images/precision.png': Uint8Array.from(Buffer.from(PNG16, 'base64')),
  })
}

function embeddedUri(document: any): string {
  const image = Object.values(document.nodes).flatMap((node: any) => node.fills ?? [])
    .find((fill: any) => typeof fill.image === 'string')?.image as string
  expect(image.startsWith('data:image/png;base64,')).toBe(true)
  return image
}

function embeddedBytes(uri: string): Uint8Array {
  return Uint8Array.from(Buffer.from(uri.slice('data:image/png;base64,'.length), 'base64'))
}

test('#2904 admits a 16-bit PNG in an explicitly sRGB Sketch archive', () => {
  const report = parseDocumentJson(import_sketch_json(archive(1)))
  expect(report.document.colorManagement ?? null).toBeNull()
  expect(report.document.designSystem.sketchContainers.sketchDocumentColorSpace).toBe(1)
  const uri = embeddedUri(report.document), bytes = embeddedBytes(uri)
  expect([...bytes]).toEqual([...Buffer.from(PNG16, 'base64')])
  expect(bytes[24]).toBe(16)

  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(report.document))
    const linear = engine.image_linear(uri)
    expect(linear[0]).not.toBe(linear[4])
    expect(engine.image_rgba8(uri).length).toBe(8)
  } finally {
    engine.free()
  }
})

test('#2904 still rejects the same bytes without an sRGB declaration', () => {
  expect(() => import_sketch_json(archive(0))).toThrow(/High-precision bitmap requires a color-managed document/)
})

test('#2904 preparation image decoder carries the sRGB declaration', async () => {
  const report = parseDocumentJson(import_sketch_json(archive(1)))
  const uri = embeddedUri(report.document)
  const remote = new VectorEngine(), assets = new VectorEngine(), ports = new MessageChannel()
  const channel = new PreparationChannel(ports.port1), kernel = new RenderKernel(assets, 'canvas', channel)
  ports.port2.onmessage = event => {
    const { id, method, args } = event.data
    try {
      if (method === 'load_document') remote.load_document(args[0])
      ports.port2.postMessage({ id, settings: remote.color_settings(),
        encodedSrgb: remote.encoded_srgb_declaration() })
    } catch (error) { ports.port2.postMessage({ id, error: String(error) }) }
  }
  try {
    await kernel.load_document(JSON.stringify(report.document))
    const linear = kernel.image_linear(uri)
    expect(linear[0]).not.toBe(linear[4])
    expect(kernel.image_rgba8(uri).length).toBe(8)
  } finally { channel.close(); ports.port2.close(); assets.free(); remote.free() }
})

test('per-layer transfer preserves every member of the small Sketch codec report', () => {
  const bytes = archive(1)
  const next = import_sketch_document(bytes)
  const serialized = import_sketch_json(bytes)
  expect(next).toEqual(JSON.parse(serialized))
  expect(hydrateDocumentValue(next)).toEqual(parseDocumentJson(serialized))
  expect(embeddedBytes(embeddedUri(next.document))).toEqual(Uint8Array.from(Buffer.from(PNG16, 'base64')))
})
