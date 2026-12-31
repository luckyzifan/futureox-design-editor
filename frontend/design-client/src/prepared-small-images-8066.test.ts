import { afterEach, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { DIRECT_IMAGE_UNITS, ROW_MEDIA_BYTES } from './document-text-transfer'
import { freezeOwnedDocument, immutableDocument } from './immutable-document'
import { blank, node, paint, stroke, type DesignNode, type Paint } from './model'
import { inlineImageReader, planInlineImages } from './prepared-inline-images'
import { postPrepared, receivePrepared } from './prepared-node-transfer'
import { installTestGlobals } from './test-dom'

const size = 128 * 1024
const count = DIRECT_IMAGE_UNITS / size
const prefix = 'data:image/png;base64,'
const image = (i: number, units = size) => ({
  ...paint('#ffffff', 'image'), image: (prefix + String(i).padStart(4, '0')).padEnd(units, 'A'),
})

function fixture(n: number, units = size) {
  const document = blank('照片 🎨')
  for (let i = 0; i < n; i++) {
    const row = node('rectangle')
    const value = image(i, units)
    const fields = i % 2 ? { strokes: [{ ...stroke(), paint: value }] } : { fills: [value] }
    if (i % 4 < 2) Object.assign(row, fields)
    else row.instance = { componentId: 'master', propertyValues: {}, overrides: { child: fields } }
    document.nodes[row.id] = row
    document.pages[0].children.push(row.id)
  }
  return document
}

function data(row: DesignNode) {
  const fields = row.instance?.overrides.child ?? row
  return (fields.fills as Paint[] | undefined)?.[0]?.image ??
    (fields.strokes as DesignNode['strokes'])[0].paint.image ?? ''
}

function send(document: ReturnType<typeof blank>, validatedJson = JSON.stringify(document)) {
  const postMessage = vi.fn()
  installTestGlobals({ self: { postMessage } })
  postPrepared({ document, validatedJson }, value => value)
  const [message, options] = postMessage.mock.calls[0]
  return { ...structuredClone(message, options), validatedJson }
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

test.each(['short', 'large', 'shared'] as const)(
  '#8066/#8067 a large collection of small paints crosses the port only once (%s)', async mode => {
    const doc = fixture(mode === 'large' ? 256 : count + 1)
    if (mode === 'shared') doc.designSystem = { ...emptySystem(), rasterAssets: {
      'fd-raster:00000000-0000-4000-8000-000000000001': prefix + 'B'.repeat(DIRECT_IMAGE_UNITS),
    } }
    const { header, stream, validatedJson } = send(doc)
    try {
      expect(stream.inlineImages?.length).toBe(doc.pages[0].children.length)
      expect(header.validatedJson.length).toBe(0)
      expect(!!stream.text.fragments).toBe(mode === 'shared')
      let clones = 0, credits = 0
      stream.port.addEventListener('message', ({ data: message }: MessageEvent) => {
        if (message.text) credits++
        if (message.block) for (const row of Object.values<DesignNode>(message.block)) clones += data(row).length
      })
      await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
      expect(clones).toBe(0)
      expect(credits).toBeLessThanOrEqual(stream.inlineImages.length + 2)
      expect(header.validatedJson === validatedJson).toBe(true)
      expect(JSON.stringify(header.document) === validatedJson).toBe(true)
      for (const id of doc.pages[0].children) {
        expect(immutableDocument(header.document.nodes[id])).toBe(true)
        expect(data(doc.nodes[id]).length).toBe(size)
      }
    } finally { stream.port.close() }
  },
)

test.each(['limit', 'escaped', 'tiny'] as const)(
  '#8066 preserve the ordinary row path for %s images', async mode => {
    const doc = mode === 'tiny' ? fixture(206, ROW_MEDIA_BYTES / 4) : fixture(mode === 'limit' ? count : count + 1)
    const json = JSON.stringify(doc)
    const { header, stream, validatedJson } = send(doc, mode === 'escaped' ? json.replace('image/png', 'image\\/png') : json)
    try {
      expect(validatedJson.length).toBeGreaterThan(DIRECT_IMAGE_UNITS)
      expect(stream.inlineImages).toBeUndefined()
      expect(header.validatedJson === validatedJson).toBe(true)
      await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
      expect(JSON.stringify(header.document) === json).toBe(true)
    } finally { stream.port.close() }
  },
)

test('#8067 a large paint cannot qualify a sparse collection of smaller images', () => {
  const doc = fixture(2)
  const ids = Object.keys(doc.nodes)
  doc.nodes[ids[0]].fills.push(image(3, DIRECT_IMAGE_UNITS))
  const json = JSON.stringify(doc)
  const plan = planInlineImages([json], doc.nodes, ids)
  expect(plan?.slots.map(slot => slot.length)).toEqual([DIRECT_IMAGE_UNITS])
  const first = { row: 0, field: 'fills' as const, index: 0, start: json.indexOf(prefix), length: size }
  if (!plan) throw Error('Missing large paint')
  expect(() => inlineImageReader([first, ...plan.slots], json.length, ids.length, 0)).toThrow(/分批图片/)
})

test('#8067 corruption in the final small image cannot publish any rows', async () => {
  const { header, stream } = send(fixture(count + 1))
  try {
    const slot = stream.inlineImages?.at(-1)
    expect(slot).toBeDefined()
    let changed = false
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (data.at === slot.start && data.text instanceof Uint8Array) {
        data.text[slot.length - 1] = 33
        changed = true
      }
    })
    await expect(new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))).rejects.toThrow(/分批图片/)
    expect(changed).toBe(true)
    expect(header.validatedJson).toBe('')
    expect(header.document.nodes).toEqual({})
  } finally { stream.port.close() }
})

test('#8067 reordered thumbnails do not hide a previously isolated larger paint', () => {
  const doc = fixture(count + 1)
  const row = node('rectangle')
  const a = image(501), b = image(502), large = image(503, ROW_MEDIA_BYTES)
  row.fills = [a, b, large]
  doc.nodes[row.id] = row
  doc.pages[0].children.push(row.id)
  const json = JSON.stringify({ ...doc, nodes: { ...doc.nodes, [row.id]: { ...row, fills: [b, a, large] } } })
  const plan = planInlineImages([json], doc.nodes, Object.keys(doc.nodes))
  expect(plan?.slots.some(slot => slot.start === json.indexOf(large.image))).toBe(true)
  expect(row.fills[2].image === large.image).toBe(true)
})

test('#8067 a reopened collection checks the entire incoming image before sharing', async () => {
  const doc = fixture(count + 1)
  const id = doc.pages[0].children[count]
  async function receive() {
    const { header, stream, validatedJson } = send(doc)
    try {
      expect(stream.inlineImages?.length).toBe(count + 1)
      await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
      expect(header.validatedJson === validatedJson).toBe(true)
      expect(freezeOwnedDocument(header.document)).toBe(true)
      return header.document
    } finally { stream.port.close() }
  }
  const original = await receive()
  const last = doc.nodes[id].fills[0]
  last.image = data(doc.nodes[id]).slice(0, -1) + 'B'
  const copy = await receive()
  expect(data(original.nodes[id]).endsWith('A')).toBe(true)
  expect(data(copy.nodes[id]).endsWith('B')).toBe(true)
  expect(original.nodes[id] === copy.nodes[id]).toBe(false)
})

test('#8066 only the smaller exact slots can establish the collection threshold', () => {
  function read(n: number, units: number) {
    const slots = Array.from({ length: n }, (_, row) => ({
      row, field: 'fills' as const, index: 0, start: row * (units + 32) + 16, length: units,
    }))
    return inlineImageReader(slots, n * (units + 32), n, 0)
  }
  expect(() => read(count, size)).toThrow(/分批图片/)
  expect(() => read(206, ROW_MEDIA_BYTES / 4)).toThrow(/分批图片/)
  expect(read(count + 1, size).lengths).toHaveLength(2 * (count + 1) + 1)
})

test('#8067 retain all image slots when large and smaller paints match in order', () => {
  const doc = fixture(count + 1)
  const ids = Object.keys(doc.nodes)
  doc.nodes[ids[0]].fills.push(image(333, ROW_MEDIA_BYTES))
  doc.nodes[ids[count]].fills.push(image(444, ROW_MEDIA_BYTES + 1))
  const plan = planInlineImages([JSON.stringify(doc)], doc.nodes, ids)
  expect(plan?.slots.length).toBe(count + 3)
  expect(plan?.slots[1].row).toBe(0)
  expect(plan?.slots.at(-1)?.row).toBe(count)
})

function withArchive(mode: 'above' | 'below' | 'boundary' | 'escaped' | 'fragmented' | 'large') {
  const layers = count / 2
  const doc = fixture(layers)
  const extra = mode === 'large' ? DIRECT_IMAGE_UNITS : mode === 'boundary' ? 0 : mode === 'below' ? -4 : 4
  const archive = { 'images/照片.png': 'B'.repeat(DIRECT_IMAGE_UNITS - layers * size + extra) }
  const designSystem = {
    ...emptySystem(),
    ...(mode === 'fragmented' && { rasterAssets: {
      'fd-raster:00000000-0000-4000-8000-000000000001': prefix + 'C'.repeat(DIRECT_IMAGE_UNITS),
    } }),
    sketchContainers: { sketchAssetImageBytes: archive },
  }
  const { nodes, ...root } = doc
  const document = mode === 'above' ? { ...doc, designSystem } : { ...root, designSystem, nodes }
  const json = JSON.stringify(document)
  return { document, ...send(document, mode === 'escaped' ? json.replace('image/png', 'image\\/png') : json) }
}

test.each(['above', 'fragmented', 'large'] as const)(
  '#8066/#8067 count small paints and exact Sketch archive bytes together (%s)', async mode => {
    const { document, header, stream, validatedJson } = withArchive(mode)
    try {
      expect(stream.inlineImages?.length).toBe(count / 2)
      expect(header.validatedJson.length).toBe(0)
      expect(Object.keys(header.document.designSystem.sketchContainers.sketchAssetImageBytes)).toEqual([])
      expect(!!stream.text.fragments).toBe(mode === 'fragmented')
      let cloned = 0
      stream.port.addEventListener('message', ({ data: message }: MessageEvent) => {
        if (message.block) for (const row of Object.values<DesignNode>(message.block)) cloned += data(row).length
      })
      await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
      expect(cloned).toBe(0)
      expect(header.validatedJson === validatedJson).toBe(true)
      expect(JSON.stringify(header.document) === JSON.stringify(document)).toBe(true)
      expect(immutableDocument(header.document.nodes[document.pages[0].children[0]])).toBe(true)
    } finally { stream.port.close() }
  },
)

test.each(['below', 'boundary', 'escaped'] as const)(
  '#8066 only exact small paints above the combined limit change the transfer (%s)', async mode => {
    const { document, header, stream, validatedJson } = withArchive(mode)
    try {
      expect(stream.inlineImages).toBeUndefined()
      expect(stream.text).toBeUndefined()
      expect(header.validatedJson === validatedJson).toBe(true)
      await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
      expect(JSON.stringify(header.document) === JSON.stringify(document)).toBe(true)
    } finally { stream.port.close() }
  },
)

test.each(['boundary', 'overlap'] as const)(
  '#8067 reject insufficient or overlapping archive credit for small paints before transfer (%s)', mode => {
    const { header, stream } = withArchive('above')
    const credit = vi.spyOn(stream.port, 'postMessage')
    try {
      expect(stream.sketchImages).toBeDefined()
      if (mode === 'boundary') stream.sketchImages.lengths['images/照片.png'] -= 4
      else stream.sketchImages.start = stream.inlineImages[0].start
      expect(() => receivePrepared(stream, header, vi.fn(), vi.fn())).toThrow(/分批/)
      expect(credit).not.toHaveBeenCalled()
    } finally { stream.port.close() }
  },
)

test('#8067 corrupt final small paint cannot publish the preceding archive', async () => {
  const { header, stream } = withArchive('fragmented')
  try {
    const slot = stream.inlineImages?.at(-1)
    expect(slot).toBeDefined()
    let changed = false
    const start = stream.text.fragments.slice(0, stream.inlineFragment).reduce((n: number, size: number) => n + size, 0) + slot.start
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (data.at === start && data.text instanceof Uint8Array) {
        data.text[slot.length - 1] = 33
        changed = true
      }
    })
    await expect(new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))).rejects.toThrow(/分批图片/)
    expect(changed).toBe(true)
    expect(header.validatedJson).toBe('')
    expect(header.document.nodes).toEqual({})
    expect(header.document.designSystem.sketchContainers.sketchAssetImageBytes).toEqual({})
  } finally { stream.port.close() }
})
