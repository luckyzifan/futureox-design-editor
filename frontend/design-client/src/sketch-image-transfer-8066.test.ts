import { readFileSync } from 'node:fs'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { expect, test, vi } from 'vitest'
import {
  encode_png_rgba, export_sketch_json, import_sketch_document, import_sketch_document_with_options,
  import_sketch_json,
} from './generated/design-kernel/design_kernel'
import { hydrateDocumentValue } from './document-compact-json'
import { prepareDocumentForEditing } from './kernel/picking'
import { createImportedCopy } from './import-identity'
import { prepareSketchLayers } from './sketch-import-ids'
import { postPrepared, receivePrepared, SPECULATIVE_STAGE_CANVAS_MAX_BYTES } from './prepared-node-transfer'
import { installTestGlobals } from './test-dom'

function png(seed: number) {
  const rgba = new Uint8Array(192 * 160 * 4)
  for (let i = 0; i < rgba.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    rgba[i] = seed >>> 24
  }
  return encode_png_rgba(192, 160, rgba)
}

function sketch(withImageStroke = true, extraAssets = false) {
  const ref = (name: string) => ({ _class: 'MSJSONFileReference', _ref_class: 'MSImageData', _ref: 'images/' + name })
  const fill = { isEnabled: true, fillType: 4, image: ref('large.png'), patternFillType: 1 }
  const page = {
    _class: 'page', do_objectID: 'p', name: 'Page',
    layers: [{
      _class: 'rectangle', do_objectID: 'a', name: 'Photo',
      frame: { x: 0, y: 0, width: 192, height: 160 },
      style: { fills: [{ isEnabled: true, fillType: 0, color: { red: 1, green: 0, blue: 0, alpha: 1 } }, fill],
        borders: withImageStroke ? [{ ...fill, thickness: 2, position: 0, image: ref('border.png') }] : [] },
    }],
  }
  const assets = {
    'images/库.png': png(3), 'images/second.png': png(4),
    ...(extraAssets ? { 'images/third.png': png(5) } : {}),
  }
  const bytes = zipSync({
    'meta.json': strToU8(JSON.stringify({ version: 143 })),
    'document.json': strToU8(JSON.stringify({
      _class: 'document', colorSpace: 1, pages: [{ _class: 'MSJSONFileReference', _ref: 'pages/p' }],
      assets: { images: [ref('second.png'), ref('库.png'), ...(extraAssets ? [ref('third.png')] : [])] },
    })),
    'pages/p.json': strToU8(JSON.stringify(page)),
    'images/large.png': png(1), 'images/border.png': png(2), ...assets,
  }, { level: 0 })
  return { bytes, assets }
}

test('#8066 large inline paints and retained archive images cross WASM without a second JSON copy', () => {
  const { bytes } = sketch()
  const expected = JSON.parse(import_sketch_json(bytes))
  const layer = expected.document.nodes.a
  expect(layer.fills.find((p: { image?: string }) => p.image)?.image.length).toBeGreaterThan(128 * 1024)
  expect(layer.strokes[0].paint.image.length).toBeGreaterThan(128 * 1024)
  const parse = JSON.parse
  let largest = 0
  const spy = vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
    largest = Math.max(largest, text.length)
    return parse(text, reviver)
  })
  const actual = (() => {
    try { return import_sketch_document(bytes) }
    finally { spy.mockRestore() }
  })()
  expect(largest).toBeGreaterThan(0)
  expect(largest).toBeLessThan(64 * 1024)
  expect(actual).toEqual(expected)
  expect(import_sketch_document_with_options(bytes, '{}')).toEqual(expected)
  expect(() => export_sketch_json(JSON.stringify(actual.document))).toThrow(/unsupported-stroke-paint/)
})

test('#8066 a representable Sketch preserves the original asset members byte for byte on export', () => {
  const { bytes, assets } = sketch(false)
  const report = import_sketch_document(bytes)
  const archive = unzipSync(export_sketch_json(JSON.stringify(report.document)))
  for (const [key, image] of Object.entries(assets)) {
    expect(Buffer.from(archive[key]).equals(Buffer.from(image))).toBe(true)
  }
})

test('#8066 public WFP archive keeps small images, metadata and warnings identical to JSON import', () => {
  const bytes = readFileSync(new URL('../../../testing/fixtures/sketch-public-20261105/ui-design-kit/[Legacy] WFP Template.sketch', import.meta.url))
  const actual = import_sketch_document(bytes)
  expect(Object.keys(actual.document.designSystem.sketchContainers.sketchAssetImageBytes)).toHaveLength(5)
  expect(actual).toEqual(JSON.parse(import_sketch_json(bytes)))
}, 60_000)

test.each(['image', 'images/库.png'])('#8066 failure restoring %s rejects the whole Sketch import', key => {
  const { bytes } = sketch()
  const set = Reflect.set
  const spy = vi.spyOn(Reflect, 'set').mockImplementation((target, property, value) =>
    property === key ? false : set(target, property, value))
  try {
    expect(() => import_sketch_document(bytes)).toThrow(/Sketch image could not be installed/)
  } finally { spy.mockRestore() }
  expect(import_sketch_document(bytes)).toEqual(JSON.parse(import_sketch_json(bytes)))
})

test('#8066 retained Sketch images travel only in the streamed wire and export unchanged', async () => {
  const { bytes, assets } = sketch(false, true)
  const imported = hydrateDocumentValue(import_sketch_document(bytes))
  prepareSketchLayers(imported.document)
  let source = ''
  const document = prepareDocumentForEditing(createImportedCopy(imported.document), json => { source = json })
  // Legal whitespace forces the streaming path with three real, individually small PNGs.
  const validatedJson = ' '.repeat(SPECULATIVE_STAGE_CANVAS_MAX_BYTES - 9) + source
  const postMessage = vi.fn()
  installTestGlobals({ self: { postMessage } })
  try { postPrepared({ document, validatedJson }, value => value) }
  finally { vi.unstubAllGlobals() }
  const [message, options] = postMessage.mock.calls[0]
  const { header, stream } = structuredClone(message, options)
  try {
    const containers = header.document.designSystem.sketchContainers
    expect(JSON.stringify(containers.sketchAssetImageBytes).length).toBe(2)
    expect(Object.keys(document.designSystem!.sketchContainers!.sketchAssetImageBytes as object)).toHaveLength(3)
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(header.validatedJson === validatedJson).toBe(true)
    expect(header.document).toEqual(document)
    const archive = unzipSync(export_sketch_json(JSON.stringify(header.document)))
    for (const [key, image] of Object.entries(assets)) {
      expect(Buffer.from(archive[key]).equals(Buffer.from(image))).toBe(true)
    }
  } finally { stream.port.close() }
})
