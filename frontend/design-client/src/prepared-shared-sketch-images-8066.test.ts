import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { freezeOwnedDocument, immutableDocument } from './immutable-document'
import { blank, node, paint, stroke } from './model'
import { postPrepared, receivePrepared } from './prepared-node-transfer'
import { sketchImageBlocks } from './prepared-sketch-images'
import { installTestGlobals } from './test-dom'

const key = 'images/图片🖌.png'
const prefix = 'data:image/png;base64,'
// Beyond the previous-document comparison limit. End just past a text block
// so the archive and paint arrive with different cut points and tail lengths.
const inlineSize = 9 * 1024 * 1024 + 128
const rasterSize = 16 * 1024 * 1024 + 128
const ref = 'fd-raster:00000000-0000-4000-8000-000000000001'
type Header = Parameters<typeof receivePrepared>[1]

function wire(header: Header, first: boolean) {
  const doc = header.document
  return '\n' + JSON.stringify(first ? { designSystem: doc.designSystem, ...doc } : doc) + ' '
}

function send(source: Header) {
  let reply!: { header: Header; stream: Parameters<typeof receivePrepared>[0] }
  installTestGlobals({ self: { postMessage(message: typeof reply, options: StructuredSerializeOptions) {
    reply = structuredClone(message, options)
  } } })
  try { postPrepared(source, value => value) }
  finally { vi.unstubAllGlobals() }
  return reply
}

async function receive(first: boolean, different: boolean, raster = false, size = inlineSize) {
  const data = 'A'.repeat(size - 4) + 'Ag=='
  const row = node('rectangle')
  row.id = 'photo'
  const image = prefix + (different ? data.slice(0, -4) + 'Aw==' : data)
  const fill = { ...paint('#ffffff', 'image'), image: raster ? ref : image }
  if (first) row.fills = [fill]
  else row.strokes = [{ ...stroke(), paint: fill }]
  const archive = { sketchContainers: { sketchAssetImageBytes: { [key]: data } } }
  const assets = raster ? { rasterAssets: { [ref]: image } } : {}
  const designSystem = { ...emptySystem(), ...(first ? { ...archive, ...assets } : { ...assets, ...archive }) }
  const document = { ...blank('存档'), nodes: { photo: row }, designSystem }
  document.pages[0].children = [row.id]
  const source = { document, validatedJson: '' }
  source.validatedJson = wire(source, first)
  const { header, stream } = send(source)
  try {
    if (raster) {
      expect(stream.inlineImages).toBeUndefined()
      expect(stream.rasterCount).toBe(1)
      if (size === inlineSize) {
        // Keep the short validated wire available for speculative canvas
        // staging before the first raster credit, in either table order.
        expect(stream.text).toBeUndefined()
        expect(stream.sketchImages).toBeUndefined()
        expect(header.validatedJson === source.validatedJson).toBe(true)
      } else expect(stream.sketchImages?.fragment).toBe(first ? 0 : 1)
    } else expect(stream.inlineImages).toHaveLength(1)
    if (!raster || size === rasterSize) expect(stream.sketchImages?.lengths[key]).toBe(size)
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    if (raster) {
      // Validate the exact wire before releasing it, as the editor does on
      // the first edit. Measure only the live document, without the wire.
      expect(header.validatedJson === source.validatedJson).toBe(true)
      header.validatedJson = ''
    }
    return header
  } finally { stream.port.close() }
}

function heapSampler() {
  const gc = (globalThis as { gc?: () => void }).gc ?? (() => {
    setFlagsFromString('--expose_gc')
    try { return runInNewContext('gc') as () => void }
    finally { setFlagsFromString('--no-expose_gc') }
  })()
  return async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()
    return process.memoryUsage().heapUsed
  }
}

test.each([true, false])('#8066/#8067 share identical Sketch archive and paint bytes only (archive first: %s)', async first => {
  const size = inlineSize
  const retained = heapSampler()
  const start = await retained()
  const same = await receive(first, false)
  const shared = await retained()
  const edit = await receive(first, true)
  const distinct = await retained()
  // String equality can flatten the entire wire. Inspect only after sampling.
  for (const result of [same, edit]) {
    const { document } = result
    const archive = document.designSystem!.sketchContainers!.sketchAssetImageBytes as Record<string, string>
    const row = document.nodes.photo
    const uri = first ? row.fills[0].image : row.strokes[0].paint.image
    expect(immutableDocument(row)).toBe(true)
    expect(archive[key] === 'A'.repeat(size - 4) + 'Ag==').toBe(true)
    expect(uri === prefix + 'A'.repeat(size - 4) + (result === same ? 'Ag==' : 'Aw==')).toBe(true)
    expect(result.validatedJson === wire(result, first)).toBe(true)
  }
  expect(distinct - shared).toBeGreaterThan(1.7 * size)
  expect(shared - start).toBeLessThan(1.4 * size)
})

test.each([true, false].flatMap(first => [inlineSize, rasterSize].map(size => ({ first, size }))))(
  '#8066/#8067 share Sketch bytes across raster credits (archive first: $first, size: $size)', async ({ first, size }) => {
    const retained = heapSampler()
    const start = await retained()
    const same = await receive(first, false, true, size)
    const shared = await retained()
    const edit = await receive(first, true, true, size)
    const distinct = await retained()
    // A one-byte edit in the last credit must keep the new tail. All earlier
    // matching credits can still use blocks owned by the current archive.
    for (const result of [same, edit]) {
      const system = result.document.designSystem!
      const archive = system.sketchContainers!.sketchAssetImageBytes as Record<string, string>
      const body = 'A'.repeat(size - 4)
      expect(archive[key] === body + 'Ag==').toBe(true)
      expect(system.rasterAssets![ref] === prefix + body + (result === same ? 'Ag==' : 'Aw==')).toBe(true)
    }
    expect(shared - start).toBeLessThan(1.4 * size)
    expect(distinct - shared).toBeLessThan(1.4 * size)
  },
)

test.each([inlineSize, rasterSize])(
  '#8067 reopening a shared Sketch raster keeps one payload per open document (%i bytes)', async size => {
    const retained = heapSampler()
    const start = await retained()
    const source = await receive(true, false, true, size)
    expect(freezeOwnedDocument(source.document)).toBe(true)
    const copy = await receive(false, false, true, size)
    expect(freezeOwnedDocument(copy.document)).toBe(true)
    const reopened = await retained()
    const edit = await receive(true, true, true, size)
    const changed = await retained()
    // Equality can flatten a rope. Inspect after sampling with both prior
    // documents still alive, including an edit confined to the last credit.
    for (const result of [source, copy, edit]) {
      const system = result.document.designSystem!
      const archive = system.sketchContainers!.sketchAssetImageBytes as Record<string, string>
      const body = 'A'.repeat(size - 4)
      expect(archive[key] === body + 'Ag==').toBe(true)
      expect(system.rasterAssets![ref] === prefix + body + (result === edit ? 'Aw==' : 'Ag==')).toBe(true)
    }
    expect(reopened - start).toBeLessThan(2.4 * size)
    expect(changed - start).toBeLessThan(3.5 * size)
  },
)

test.each([3, 72])('#8067 an FD with %i paints and matching raster references needs no Sketch archive to share their bytes', async count => {
  const size = 18 * 1024 * 1024 / count
  const id = (i: number) => ref.slice(0, -2) + String(i + 1).padStart(2, '0')
  const uri = (i: number) => prefix + 'A'.repeat(8192) + String(i).padStart(4, '0').repeat((size - 8192) / 4)
  const open = async () => {
    const document = blank('内嵌与引用')
    const assets: Record<string, string> = {}
    const row = node('rectangle')
    row.id = 'photo'
    row.fills = []
    for (let i = 0; i < count; i++) {
      const image = uri(i)
      assets[id(i)] = image
      row.fills.push({ ...paint('#ffffff', 'image'), image }, { ...paint('#ffffff', 'image'), image: id(i) })
    }
    // Include a same-size edit in the final credit and a MIME-only change.
    assets[id(count)] = uri(0).slice(0, -1) + 'B'
    assets[id(count + 1)] = uri(1).replace('image/png', 'image/gif')
    document.designSystem = { ...emptySystem(), rasterAssets: assets }
    document.nodes[row.id] = row
    document.pages[0].children.push(row.id)
    const validatedJson = JSON.stringify(document)
    const { header, stream } = send({ document, validatedJson })
    try {
      expect(stream.sketchImages).toBeUndefined()
      expect(stream.inlineImages).toHaveLength(count)
      expect(stream.rasterCount).toBe(count + 2)
      await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
      expect(header.validatedJson === validatedJson).toBe(true)
      return header.document
    } finally { stream.port.close() }
  }

  const heap = heapSampler()
  const start = await heap()
  const result = await open()
  const initial = await heap()
  const assets = result.designSystem!.rasterAssets!
  const fills = result.nodes.photo.fills
  for (let i = 0; i < count; i++) {
    expect(fills[2 * i].image === uri(i)).toBe(true)
    expect(fills[2 * i + 1].image).toBe(id(i))
    expect(assets[id(i)] === uri(i)).toBe(true)
  }
  expect(assets[id(count)] === uri(0).slice(0, -1) + 'B').toBe(true)
  expect(assets[id(count + 1)] === uri(1).replace('image/png', 'image/gif')).toBe(true)
  // Full reads can flatten both ropes. Keep the graph alive and check the
  // footprint both before and after a consumer has inspected every URI.
  const inspected = await heap()
  expect(Object.keys(result.designSystem!.rasterAssets!)).toHaveLength(count + 2)
  const budget = size * (count + 2) + 4 * 1024 * 1024
  expect.soft(initial - start).toBeLessThan(budget)
  expect(inspected - start).toBeLessThan(budget)
})

const groups = [3, 72].flatMap(count => [false, true].map(equal => ({ count, equal })))
test.each(groups)('#8067 after tab close the current FD owns $count images (equal lengths: $equal)', async ({ count, equal }) => {
  // Cross the streaming threshold with members below the prior-archive
  // comparison limit. Exercise both individual and multi-block rasters.
  const units = 18 * 1024 * 1024 / count
  const sizes = Array.from({ length: count }, (_, i) => units + (equal ? 0 : 4 * i))
  const total = sizes.reduce((a, b) => a + b)
  const name = (i: number) => 'images/' + i + '.png'
  const id = (i: number) => ref.slice(0, -2) + String(i + 1).padStart(2, '0')
  const body = (i: number) => equal
    ? 'A'.repeat(4096) + String(i).padStart(4, '0').repeat((units - 4096) / 4)
    : 'ABC'[i % 3].repeat(sizes[i])
  const open = async () => {
    const document = blank('FD')
    const entries = sizes.map((_, i) => [id(i), prefix + body(i)])
    document.designSystem = { ...emptySystem(),
      sketchContainers: { sketchAssetImageBytes: Object.fromEntries(sizes.map((_, i) => [name(i), body(i)])) },
      rasterAssets: Object.fromEntries(equal ? entries.reverse() : entries),
    }
    const validatedJson = JSON.stringify(document)
    const { header, stream } = send({ document, validatedJson })
    try {
      expect(stream.rasterCount).toBe(sizes.length)
      await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
      expect(header.validatedJson === validatedJson).toBe(true)
      expect(freezeOwnedDocument(header.document)).toBe(true)
      return header.document.designSystem!
    } finally { stream.port.close() }
  }
  const retained = heapSampler()
  const start = await retained()
  const reopen = async () => {
    const prior = await open()
    const current = await open()
    return { current, closed: new WeakRef(prior.rasterAssets!) }
  }
  const { current, closed } = await reopen()
  const end = await retained()
  expect(closed.deref() === undefined).toBe(true)
  for (const i of sizes.keys()) {
    expect((current.sketchContainers!.sketchAssetImageBytes as Record<string, string>)[name(i)] === body(i)).toBe(true)
    expect(current.rasterAssets![id(i)] === prefix + body(i)).toBe(true)
  }
  expect(end - start).toBeLessThan(1.4 * total)
})

test.each([false, true])('#8066/#8067 repeated archive members stay shared after inspection (raster: %s)', async raster => {
  const size = 1024 * 1024 + 128
  const names = Array.from({ length: 20 }, (_, i) => 'images/副本-' + i + '.png')
  // Same size and hint. One member differs only in the final credit.
  const body = (i: number) => 'A'.repeat(size - 4) + (i === 10 ? 'Aw==' : 'Ag==')
  const open = async () => {
    const document = blank('Sketch')
    document.designSystem = { ...emptySystem(),
      sketchContainers: { sketchAssetImageBytes: Object.fromEntries(names.map((name, i) => [name, body(i)])) },
      ...(raster && { rasterAssets: { [ref]: prefix + body(0) } }),
    }
    const { header, stream } = send({ document, validatedJson: JSON.stringify(document) })
    try {
      expect(stream.rasterCount).toBe(raster ? 1 : 0)
      expect(Object.keys(stream.sketchImages!.lengths)).toEqual(names)
      await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
      return header
    } finally { stream.port.close() }
  }
  const retained = heapSampler()
  const start = await retained()
  const result = await open()
  const received = await retained()
  const system = result.document.designSystem!
  const archive = system.sketchContainers!.sketchAssetImageBytes as Record<string, string>
  // Comparing the assembled strings can flatten each one independently.
  for (const [i, name] of names.entries()) expect(archive[name] === body(i)).toBe(true)
  if (raster) expect(system.rasterAssets![ref] === prefix + body(0)).toBe(true)
  const inspected = await retained()
  expect(result.validatedJson === JSON.stringify(result.document)).toBe(true)
  expect(received - start).toBeLessThan(5 * size)
  expect(inspected - start).toBeLessThan(6 * size)
})

test('#8067 direct archive candidates are bounded and never replace a different raster of equal size', () => {
  const body = 'A'.repeat(128 * 1024)
  const other = 'B'.repeat(body.length)
  const direct = sketchImageBlocks({ [key]: body, 'images/other.png': other })
  const read = () => direct(body.length + prefix.length, prefix, 'raster')!
  expect(read()(body, true)).toBe(prefix + body)
  expect(read()(other, true)).toBe(prefix + other)
  expect(read()('C'.repeat(body.length), true)).toBeUndefined()
  const mismatch = read()
  expect(mismatch(body.slice(0, 32768), false)).toBe(prefix + body.slice(0, 32768))
  expect(mismatch(other.slice(32768), true)).toBeUndefined()
  for (const value of ['AA==', 'A'.repeat(rasterSize)]) {
    expect(sketchImageBlocks({ [key]: value })(value.length + prefix.length, prefix, 'raster')).toBeUndefined()
  }
  for (const value of [{ other: body }, { [key]: [body] }, Object.create({ [key]: body })]) {
    expect(sketchImageBlocks(value)(body.length + prefix.length, prefix, 'raster')).toBeUndefined()
  }
})

test('#8066 equal-length members split across credits still require a full match, including the tail', () => {
  const shared = sketchImageBlocks()
  const size = 128 * 1024
  const first = 'A'.repeat(size)
  const second = first.slice(0, 4096) + 'B'.repeat(size - 4096)
  for (const body of [first, second]) {
    const remember = shared(size)!
    for (let i = 0; i < size; i += 4097) {
      expect(remember(body.slice(i, i + 4097), i + 4097 >= size)).toBeUndefined()
    }
  }
  const read = (mode: 'whole' | 'raster') => shared(size + prefix.length, prefix, mode)!
  expect(read('whole')(second, true)).toBe(prefix + second)
  expect(read('raster')(first, true)).toBe(prefix + first)
  expect(read('raster')(second, true)).toBe(prefix + second)
  const changed = second.slice(0, -1) + 'C'
  expect(read('whole')(changed, true)).toBeUndefined()
  const partial = read('raster')
  expect(partial(second.slice(0, 65536), false)).toBe(prefix + second.slice(0, 65536))
  expect(partial(changed.slice(65536), true)).toBeUndefined()
  expect(read('raster')(second, true)).toBe(prefix + second)
})

test('a length hit requires every byte, keeps the receiving MIME type and respects previous-document hits', () => {
  const shared = sketchImageBlocks()
  const body = 'A'.repeat(128 * 1024) + 'Ag=='
  const remember = shared(body.length)!
  for (let i = 0; i < body.length; i += 8191) {
    expect(remember(body.slice(i, i + 8191), i + 8191 >= body.length)).toBeUndefined()
  }
  const header = 'data:image/webp;base64,'
  const compare = (input: string, prior?: string) => {
    const read = shared(body.length + header.length, header)!
    expect(read(input.slice(0, 45678), false)).toBeUndefined()
    return read(input.slice(45678), true, prior)
  }
  for (const i of [0, 8191, 45678, body.length - 3]) {
    expect(compare(body.slice(0, i) + 'B' + body.slice(i + 1))).toBeUndefined()
  }
  expect(compare(body, header + body)).toBeUndefined()
  expect(compare(body)).toBe(header + body)
  const read = shared(body.length + header.length, header, 'raster')!
  expect(read(body.slice(0, 45678), false)).toBe(header + body.slice(0, 45678))
  expect(read('B', false)).toBeUndefined()
  expect(read(body.slice(45679), true)).toBeUndefined()
  expect(shared(body.length + header.length + 4, header, 'raster')).toBeUndefined()
  expect(shared(body.length + header.length, header, 'raster')!(body, true)).toBe(header + body)
  expect(sketchImageBlocks()(body.length)!(body, true)).toBeUndefined()
})

test('#8066 same-hint Sketch images compare every byte even across different credit boundaries', () => {
  const catalogue = sketchImageBlocks()
  const a = 'A'.repeat(128 * 1024)
  const b = a.slice(0, 92000) + 'B' + a.slice(92001)
  const read = (payload: string, step: number, mime = '') => {
    const put = catalogue(payload.length + mime.length, mime)
    if (!put) throw new Error('missing block reader')
    for (let i = 0; i < payload.length; i += step) {
      const last = i + step >= payload.length
      const result = put(payload.slice(i, i + step), last)
      if (last) return result
      expect(result).toBeUndefined()
    }
  }
  expect(read(a, 24007)).toBeUndefined()
  expect(read(b, 31009)).toBeUndefined()
  expect(read(b, 4001, prefix) === prefix + b).toBe(true)
  expect(read(a, 66007) === a).toBe(true)
  expect(read(b.slice(0, -1) + 'C', 31009, prefix)).toBeUndefined()
  expect(read('D' + b.slice(1), 8193)).toBeUndefined()
  expect(read(b, 8191, 'data:image/webp;base64,') === 'data:image/webp;base64,' + b).toBe(true)
  // The first credit can end before the header hint. Split the middle
  // band across credits, then re-read it with a different MIME prefix.
  for (const byte of ['C', 'D', 'E']) {
    const body = a.slice(0, 65532) + byte.repeat(16) + a.slice(65548)
    expect(read(body, 8193)).toBeUndefined()
    expect(read(body, 4097, prefix) === prefix + body).toBe(true)
    const edited = body.slice(0, 72000) + 'F' + body.slice(72001)
    expect(read(edited, 8192, prefix)).toBeUndefined()
    expect(read(body, 65537) === body).toBe(true)
  }
})

test('#8066 a full alternate index declines further reuse without displacing verified images', () => {
  const catalogue = sketchImageBlocks()
  const variants = Array.from('ABCDEFGHIJ', byte => 'A'.repeat(32768) + byte.repeat(8) + 'A'.repeat(32760))
  const read = (data: string) => catalogue(data.length)!(data, true)
  for (const value of variants) expect(read(value)).toBeUndefined()
  // One primary and eight alternatives. A miss leaves the caller's own
  // verified blocks intact, even if the same overflow image arrives again.
  expect(read(variants[9])).toBeUndefined()
  for (const value of variants.slice(0, 9)) expect(read(value) === value).toBe(true)
})
