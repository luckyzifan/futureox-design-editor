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

const mib = 1024 ** 2

function sketchReply(size: number, rasterSize = 0) {
  const document = blank('图库副本')
  const archive = { 'images/图.png': 'A'.repeat(size / 2), 'images/photo.png': 'B'.repeat(size / 2) }
  const raster = 'fd-raster:00000000-0000-4000-8000-000000000001'
  document.designSystem = {
    ...emptySystem(),
    ...(rasterSize && { rasterAssets: { [raster]: 'data:image/png;base64,' + 'C'.repeat(rasterSize) } }),
    sketchContainers: { sketchAssetImageBytes: archive, label: '🎨' },
  }
  const validatedJson = JSON.stringify(document)
  const postMessage = vi.fn()
  installTestGlobals({ self: { postMessage } })
  postPrepared({ document, validatedJson }, value => value)
  const [message, options] = postMessage.mock.calls[0]
  const reply = structuredClone(message, options)
  return { header: reply.header ?? reply, stream: reply.stream, validatedJson, archive }
}

test.each([0, mib, 16 * mib])('#8066/#8067 send a large Sketch table once on short wires with %i raster bytes', async size => {
  const { header, stream, validatedJson, archive } = sketchReply(18 * mib, size)
  try {
    expect(validatedJson.length > SPECULATIVE_STAGE_CANVAS_MAX_BYTES).toBe(size === 16 * mib)
    expect(Object.keys(header.document.designSystem.sketchContainers.sketchAssetImageBytes)).toEqual([])
    expect(header.validatedJson.length).toBe(0)
    expect(stream.wire).toBeUndefined()
    expect(!!stream.text.fragments).toBe(size === 16 * mib)
    expect(stream.sketchImages.fragment).toBe(size === 16 * mib ? 1 : 0)
    let largest = 0, received = 0
    const decoder = new TextDecoder()
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (!data.text) return
      const units = typeof data.text === 'string' ? data.text.length : decoder.decode(data.text).length
      largest = Math.max(largest, units)
      received += units
    })
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(largest).toBe(512 * 1024)
    expect(received).toBe(stream.text.fragments?.reduce((n: number, x: number) => n + x, 0) ?? validatedJson.length)
    expect(header.validatedJson === validatedJson).toBe(true)
    expect(JSON.stringify(header.document) === validatedJson).toBe(true)
    for (const [key, data] of Object.entries(archive)) {
      expect(header.document.designSystem.sketchContainers.sketchAssetImageBytes[key] === data).toBe(true)
    }
  } finally { stream?.port.close() }
})

test('a 16 MiB Sketch table still uses the direct reply', () => {
  const { header, stream, validatedJson } = sketchReply(16 * mib)
  try {
    expect(stream).toBeUndefined()
    expect(header.validatedJson === validatedJson).toBe(true)
  } finally { stream?.port.close() }
})

test('a small Sketch descriptor cannot enable a short text stream', () => {
  const { port1, port2 } = new MessageChannel()
  const document = blank()
  document.designSystem = { ...emptySystem(), sketchContainers: { sketchAssetImageBytes: {} } }
  const stream = {
    port: port1, nodeCount: 0, rasterCount: 0, text: { length: 20 * mib },
    sketchImages: { fragment: 0, start: 80, lengths: { 'images/x': 16 * mib } },
  }
  const credit = vi.spyOn(port1, 'postMessage')
  try {
    expect(() => receivePrepared(stream, { document, validatedJson: '' }, vi.fn(), vi.fn())).toThrow(/分批文本/)
    expect(credit).not.toHaveBeenCalled()
  } finally { port1.close(); port2.close() }
})

test('invalid image data in a short Sketch stream cannot publish a partial table', async () => {
  const { header, stream } = sketchReply(18 * mib)
  let corrupted = false
  stream.port.addEventListener('message', ({ data }: MessageEvent) => {
    if (data.at === mib && data.text instanceof Uint8Array) {
      data.text[0] = 33 // Not a base64 character.
      corrupted = true
    }
  })
  try {
    await expect(new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))).rejects.toThrow(/分批 Sketch 图片/)
    expect(corrupted).toBe(true)
    expect(header.validatedJson).toBe('')
    expect(header.document.designSystem.sketchContainers.sketchAssetImageBytes).toEqual({})
  } finally { stream.port.close() }
})
