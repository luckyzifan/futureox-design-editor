import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest'
import { pinDocumentCapacity } from './document-capacity'
import { DIRECT_DOCUMENT_TEXT_UNITS, ROW_MEDIA_BYTES } from './document-text-transfer'
import { inlineFontReader } from './prepared-inline-fonts'
import { freezeOwnedDocument } from './immutable-document'
import { installTestGlobals } from './test-dom'
import { blank } from './model'
import { postPrepared, receivePrepared } from './prepared-node-transfer'

pinDocumentCapacity(1024 ** 3)
const units = 8 * 1024 ** 2
const ids = ['a', 'b', 'c', 'd']

// Keep the same IDs but reverse catalogue order and change the metadata.
// A spy retaining the sender or its messages would bias the heap measurements.
async function receive(family: string, tail: string, size: number, names: string[]) {
  const document = blank('Reopen')
  const keys = family === 'First' ? names : [...names].reverse()
  document.fonts = Object.fromEntries(keys.map(id => [
    id, { family: family + id, data: id + 'A'.repeat(size - 2) + tail },
  ]))
  return transfer(document, names.length)
}

async function transfer(document: ReturnType<typeof blank>, count: number) {
  type Header = Parameters<typeof receivePrepared>[1]
  let reply!: { header: Header; stream: Parameters<typeof receivePrepared>[0] }
  installTestGlobals({ self: { postMessage(message: typeof reply, options: StructuredSerializeOptions) {
    reply = structuredClone(message, options)
  } } })
  try {
    postPrepared({ document, validatedJson: JSON.stringify(document) }, value => value)
  } finally { vi.unstubAllGlobals() }
  const { header, stream } = reply
  try {
    expect(stream.inlineFonts).toHaveLength(count)
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    return header
  } finally { stream.port.close() }
}

function heapSampler() {
  const gc = (globalThis as { gc?: () => void }).gc ?? (() => {
    setFlagsFromString('--expose_gc')
    try { return runInNewContext('gc') as () => void }
    finally { setFlagsFromString('--no-expose_gc') }
  })()
  return async function retained() {
    // Let the ports retire and leave the job that pinned any WeakRef targets.
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()
    return process.memoryUsage().heapUsed
  }
}

const cases = [
  { mode: 'short multi-face', size: 6 * 1024 ** 2, names: ids.slice(0, 3) },
  { mode: 'long multi-face', size: units, names: ids },
  { mode: 'multi-block', size: 17 * 1024 ** 2 + 4, names: ['x', 'y'] },
]

test.each(cases)('#8067 reopening $mode fonts keeps a single copy of unchanged bytes', async ({ size, names }) => {
  const retained = heapSampler()
  const first = await receive('First', 'A', size, names)
  expect(freezeOwnedDocument(first.document)).toBe(true)
  const baseline = await retained()
  const copy = await receive('Copy', 'A', size, names)
  expect(freezeOwnedDocument(copy.document)).toBe(true)
  const reopened = await retained()
  const edited = await receive('Edited', 'B', size, names)
  const changed = await retained()

  for (const id of names) {
    const prior = first.document.fonts![id], next = copy.document.fonts![id]
    expect(next === prior).toBe(false)
    expect(next.family).toBe('Copy' + id)
    expect(next.data === prior.data).toBe(true)
    expect(prior.data.endsWith('A')).toBe(true)
    expect(edited.document.fonts![id].data.endsWith('B')).toBe(true)
  }
  // Reading a whole JSON rope may flatten it. Check exactness only after GC.
  for (const result of [first, copy, edited]) {
    expect(result.validatedJson === JSON.stringify(result.document)).toBe(true)
  }
  expect(changed - reopened).toBeGreaterThan(names.length * size * 0.75)
  expect(reopened - baseline).toBeLessThan(names.length * size * 0.2)
})

test.each(cases)('#8067 mutable $mode font catalogues are never inspected on reopen', async ({ size, names }) => {
  const prior = await receive('First', 'A', size, names)
  Object.defineProperty(prior.document.fonts!, names[0], { get() { throw Error('unexpected read') } })
  const copy = await receive('Copy', 'B', size, names)
  expect(copy.document.fonts![names[0]].data.endsWith('B')).toBe(true)
})

test('#8067 reading chunked font bytes does not leave a second payload in the wire', async () => {
  const retained = heapSampler()
  const size = 17 * 1024 ** 2, names = ['x', 'y']
  const start = await retained()
  const result = await receive('First', 'A', size, names)
  for (const face of Object.values(result.document.fonts!)) {
    expect(/^[A-Za-z0-9+/]*={0,2}$/.test(face.data)).toBe(true)
  }
  const delta = (await retained()) - start
  expect(result.validatedJson === JSON.stringify(result.document)).toBe(true)
  expect(delta).toBeLessThan(size * names.length * 1.25)
})

test.each([
  { count: 48, size: 384 * 1024 },
  { count: 17, size: 2 * 1024 ** 2 + 128 },
])('#8067 share collection bytes across $count distinct font faces ($size units)', async ({ count, size }) => {
  // A TTC has one payload and distinct indices. Include an equal-size file
  // with the same header and interior hint but an edit in the middle or tail.
  const editedAt = size > 1024 ** 2 ? 1024 ** 2 : size - 4
  const bytes = (i: number) => 'A'.repeat(editedAt) + (i === 2 ? 'B' : 'A') + 'A'.repeat(size - editedAt - 4) + 'g=='
  const names = Array.from({ length: count }, (_, i) => 'collection-' + i)
  const open = () => {
    const document = blank('字形集合')
    document.fonts = Object.fromEntries(names.map((id, index) => [
      id, { family: 'Face ' + index, index, data: bytes(index) },
    ]))
    return transfer(document, count)
  }
  const retained = heapSampler()
  const start = await retained()
  const result = await open()
  const received = await retained()
  const fonts = result.document.fonts!
  for (const [index, id] of names.entries()) {
    expect(fonts[id].family).toBe('Face ' + index)
    expect(fonts[id].index).toBe(index)
    expect(fonts[id].data === bytes(index)).toBe(true)
  }
  // Inspect each assembled string before measuring again. Checking the
  // complete JSON first could flatten the entire validated document.
  const inspected = await retained()
  expect(result.validatedJson === JSON.stringify(result.document)).toBe(true)
  expect(received - start).toBeLessThan(4 * size)
  expect(inspected - start).toBeLessThan(4 * size)
})

test('#8067 a changed middle block invalidates a matching prefix and suffix', () => {
  const size = 17 * 1024 ** 2
  const previous = { face: { family: 'Old', data: 'A'.repeat(size) } }
  expect(freezeOwnedDocument(previous)).toBe(true)
  const reader = inlineFontReader([{ index: 0, start: 8, length: size, chunked: true }],
    { face: { family: 'New', data: '' } }, { length: size + 9 }, ROW_MEDIA_BYTES, new WeakRef(previous))
  const block = 'A'.repeat(512 * 1024)
  const middle = 9 * block.length
  reader.read('"data":"', false)
  for (let at = 0; at < size; at += block.length) {
    reader.read(at === middle ? 'B' + block.slice(1) : block, true)
  }
  reader.read('"', false)
  const face = reader.finish().face
  expect(face.data[middle]).toBe('B')
  expect(previous.face.data[middle]).toBe('A')
  expect(face.family).toBe('New')
})

test('#8067 do not inspect the old catalogue for an unbounded comparison', () => {
  const length = DIRECT_DOCUMENT_TEXT_UNITS + 4
  const prior = new WeakRef({ face: { family: 'Old', data: '' } })
  const read = vi.spyOn(prior, 'deref')
  try {
    const reader = inlineFontReader([{ index: 0, start: 8, length, chunked: true }],
      { face: { family: 'New', data: '' } }, { length: length + 9 }, ROW_MEDIA_BYTES, prior)
    reader.read('"data":"', false)
    reader.read('A'.repeat(512 * 1024), true)
    expect(read).not.toHaveBeenCalled()
  } finally { read.mockRestore() }
})
