import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { freezeOwnedDocument } from './immutable-document'
import { blank } from './model'
import { postPrepared, receivePrepared } from './prepared-node-transfer'
import { planSketchImages, sketchImageReader } from './prepared-sketch-images'
import { installTestGlobals } from './test-dom'

const units = 2 * 1024 * 1024
const names = Array.from({ length: 17 }, (_, index) => 'images/' + (index % 2 ? 'photo-' : '图库-') + index + '.png')
const images = (doc: ReturnType<typeof blank>) =>
  doc.designSystem!.sketchContainers!.sketchAssetImageBytes as Record<string, string>

// Retain both the original document and its wire, just as an open document
// can still own its validated source while a new FD copy is being admitted.
async function receive(name: string, tail: string) {
  const document = blank(name)
  const keys = name === 'source' ? names : [...names].reverse()
  const entries = keys.map(key => [key, String(names.indexOf(key)).padStart(4, '0') + 'A'.repeat(units - 5) + tail])
  document.designSystem = { ...emptySystem(), sketchContainers: {
    sketchAssetImageBytes: Object.fromEntries(entries), label: name,
  } }
  type Header = Parameters<typeof receivePrepared>[1]
  let reply!: { header: Header; stream: Parameters<typeof receivePrepared>[0] }
  installTestGlobals({ self: { postMessage(message: typeof reply, options: StructuredSerializeOptions) {
    reply = structuredClone(message, options)
  } } })
  try { postPrepared({ document, validatedJson: JSON.stringify(document) }, value => value) }
  finally { vi.unstubAllGlobals() }
  const { header, stream } = reply
  try {
    expect(Object.keys(stream.sketchImages!.lengths)).toEqual(keys)
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    return header
  } finally { stream.port.close() }
}

test('#8067 identical retained Sketch assets are shared with the reopened FD and its validated text', async () => {
  const gc = (globalThis as { gc?: () => void }).gc ?? (() => {
    setFlagsFromString('--expose_gc')
    try { return runInNewContext('gc') as () => void }
    finally { setFlagsFromString('--no-expose_gc') }
  })()
  async function retained() {
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()
    return process.memoryUsage().heapUsed
  }

  const original = await receive('source', 'A')
  expect(freezeOwnedDocument(original.document)).toBe(true)
  const start = await retained()
  const copy = await receive('reopened', 'A')
  expect(freezeOwnedDocument(copy.document)).toBe(true)
  const reopened = await retained()
  const edited = await receive('modified', 'B')
  const changed = await retained()
  expect(images(copy.document) === images(original.document)).toBe(false)
  expect(copy.document.designSystem!.sketchContainers!.label).toBe('reopened')
  for (const key of names) {
    expect(images(copy.document)[key] === images(original.document)[key]).toBe(true)
    expect(images(original.document)[key].endsWith('A')).toBe(true)
    expect(images(edited.document)[key].endsWith('B')).toBe(true)
  }
  // Reading a whole JSON string can flatten it. Only compare after sampling.
  for (const value of [original, copy, edited]) {
    expect(value.validatedJson === JSON.stringify(value.document)).toBe(true)
  }
  expect(changed - reopened).toBeGreaterThan(names.length * units * 0.75)
  expect(reopened - start).toBeLessThan(names.length * units * 0.2)
})

test('#8067 a prior mutable archive cannot be a source of image data', async () => {
  const prior = await receive('source', 'A')
  Object.defineProperty(images(prior.document), names[0], { get() { throw Error('unexpected read') } })
  const next = await receive('copy', 'B')
  expect(images(next.document)[names[0]].endsWith('B')).toBe(true)
})

test('assemble exact Sketch bytes even across a partial match, a changed length and split Unicode names', () => {
  const prior = { 'images/图🎨': 'ABCD1234', 'images/a': '1234', 'images/b': 'ABCD', 'images/c': 'ABCD' }
  const images = { 'images/b': 'ABCD', 'images/图🎨': 'ABCD1235', 'images/a': '12345678', 'images/new': 'Ag==' }
  const body = JSON.stringify({ sketchAssetImageBytes: images, extra: 'after' })
  const first = '{"rasters":"'
  const source = '","containers":' + body + '}'
  const text = { length: first.length + 1000 + source.length, fragments: [first.length, source.length] }
  const plan = planSketchImages([first, source], images, 4)!
  for (const width of [1, 2, 3, 7, 31, 150]) {
    const reader = sketchImageReader(plan, {}, text, 4, new WeakRef(prior))
    let part = ''
    for (let i = 0; i < source.length; i += width) {
      part = reader.read(first.length + i, source.slice(i, i + width), part)
      expect(part).toBe(source.slice(0, i + width))
    }
    expect(reader.finish()).toEqual(images)
  }
})

test('a matching Sketch prefix does not admit invalid padding, alphabet or an unclosed value', () => {
  const images = { 'images/x': 'ABCD1234' }
  const body = JSON.stringify({ sketchAssetImageBytes: images })
  const plan = planSketchImages([body], images, 4)!
  const offset = body.indexOf('1234')
  for (const bad of ['1=34', '12?4', '1234x']) {
    const reader = sketchImageReader(plan, {}, { length: body.length }, 4, new WeakRef(images))
    const part = reader.read(0, body.slice(0, offset))
    expect(() => reader.read(offset, bad, part)).toThrow(/分批/)
    expect(() => reader.finish()).toThrow(/分批/)
  }
})

test('oversized members never inspect or flatten a previous image', () => {
  const length = 8 * 1024 * 1024 + 4
  const old = { get 'images/photo'(): string { throw Error('unexpected old image read') } }
  const image = 'B'.repeat(length)
  const body = JSON.stringify({ sketchAssetImageBytes: { 'images/photo': image } })
  const plan = planSketchImages([body], { 'images/photo': image }, 4)!
  const reader = sketchImageReader(plan, {}, { length: body.length }, 4, new WeakRef(old))
  let part = ''
  for (let i = 0; i < body.length; i += units) part = reader.read(i, body.slice(i, i + units), part)
  expect(reader.finish()['images/photo'] === image).toBe(true)
  expect(part === body).toBe(true)
})
