import { afterEach, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { blank, node, paint } from './model'
import { postPrepared, receivePrepared, SPECULATIVE_STAGE_CANVAS_MAX_BYTES } from './prepared-node-transfer'
import { planSketchImages, sketchImageReader } from './prepared-sketch-images'
import { installTestGlobals } from './test-dom'

const images = { 'images/a".png': 'Aw==', 'images/库.png': 'AQI=', 'images/b': '/w==' }
const wire = JSON.stringify({ sketchAssetImageBytes: images })
const plan = planSketchImages([wire], images, 4)!
const text = { length: wire.length }

afterEach(() => vi.unstubAllGlobals())

test('restore Sketch member names, padding and delimiters split anywhere', () => {
  const reader = sketchImageReader(plan, {}, text, 4)
  for (let i = 0; i < wire.length; i++) reader.read(i, wire[i])
  expect(reader.finish()).toEqual(images)
})

test('keep small, reordered, escaped, malformed or unrelated metadata in the header', () => {
  expect(planSketchImages([wire], images, 12)).toBeUndefined()
  expect(planSketchImages([wire], Object.fromEntries(Object.entries(images).reverse()), 4)).toBeUndefined()
  expect(planSketchImages([wire.replace('/w==', '\\/w==')], images, 4)).toBeUndefined()
  expect(planSketchImages([wire.replace('Aw==', 'Aw=Z')], { ...images, 'images/a".png': 'Aw=Z' }, 4)).toBeUndefined()
  expect(planSketchImages([wire], { __proto__: null, constructor: '/w==' }, 0)).toBeUndefined()
})

test('refuse invalid Sketch descriptors, raster gaps and occupied placeholders before credit', () => {
  const empty = {}
  for (const invalid of [
    { ...plan, fragment: -1 }, { ...plan, start: 3 }, { ...plan, extra: true },
    { ...plan, lengths: { ...plan.lengths, 'images/b': 3 } },
    { ...plan, lengths: JSON.parse('{"__proto__":8}') },
  ]) expect(() => sketchImageReader(invalid, empty, text, 4)).toThrow(/分批/)
  expect(() => sketchImageReader(plan, empty, { ...text, fragments: [wire.length - 2, 2] }, 4)).toThrow(/分批/)
  expect(() => sketchImageReader(plan, images, text, 4)).toThrow(/分批/)
  expect(() => sketchImageReader(plan, empty, undefined, 4)).toThrow(/分批/)
})

test.each([['库', 'x'], ['Aw==', 'Aw=A'], ['Aw==', 'A==='], ['/w==', '+?=='], ['"}', '" ']])(
  'reject changed Sketch keys or malformed chunks at %s', (before, after) => {
    const reader = sketchImageReader(plan, {}, text, 4)
    const bad = wire.replace(before, after)
    expect(() => {
      for (let i = 0; i < bad.length; i++) reader.read(i, bad[i])
    }).toThrow(/分批/)
    expect(() => reader.finish()).toThrow(/分批/)
  },
)

test('#8066 streamed Sketch archive after shared raster, isolated paint, paired gap and font', async () => {
  const doc = blank('素材库')
  const layer = node('rectangle')
  const image = 'data:image/png;base64,' + 'A'.repeat(200 * 1024)
  layer.fills = [{ ...paint('#ffffff', 'image'), image }, { ...paint('#ffffff', 'image'), image }]
  doc.nodes[layer.id] = layer
  doc.pages[0].children.push(layer.id)
  doc.fonts = { 'f': { family: 'Face', data: 'B'.repeat(512 * 1024) } }
  const key = 'fd-raster:00000000-0000-4000-8000-000000000001'
  const large = { ...images, 'images/main': 'C'.repeat(SPECULATIVE_STAGE_CANVAS_MAX_BYTES) }
  doc.designSystem = {
    ...emptySystem(), rasterAssets: { [key]: 'data:image/png;base64,' + 'D'.repeat(8 * 1024 ** 2) },
    sketchContainers: { sketchAssetImageBytes: large, label: '🎨' },
  }
  const validatedJson = JSON.stringify(doc)
  const postMessage = vi.fn()
  installTestGlobals({ self: { postMessage } })
  postPrepared({ document: doc, validatedJson }, value => value)
  const [message, options] = postMessage.mock.calls[0]
  const { header, stream } = structuredClone(message, options)
  try {
    expect(stream.inlineImages).toHaveLength(2)
    expect(stream.inlineFonts).toHaveLength(1)
    expect(stream.sketchImages.fragment).toBe(1)
    expect(JSON.stringify(header).length).toBeLessThan(4096)
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(header.validatedJson === validatedJson).toBe(true)
    expect(JSON.stringify(header.document) === validatedJson).toBe(true)
    expect(JSON.stringify(doc) === validatedJson).toBe(true)
  } finally { stream.port.close() }
})
