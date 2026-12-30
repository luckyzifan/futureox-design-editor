import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest'
import { freezeOwnedDocument } from './immutable-document'
import { installTestGlobals } from './test-dom'
import { blank } from './model'
import { postPrepared, receivePrepared } from './prepared-node-transfer'

const units = 8 * 1024 ** 2
const ids = ['a', 'b', 'c', 'd']

// Keep the same IDs but reverse catalogue order and change the metadata.
// A spy retaining the sender or its messages would bias the heap measurements.
async function receive(family: string, tail: string, size = units, names = ids) {
  const document = blank('Reopen')
  const keys = family === 'First' ? names : [...names].reverse()
  document.fonts = Object.fromEntries(keys.map(id => [
    id, { family: family + id, data: id + 'A'.repeat(size - 2) + tail },
  ]))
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
    expect(stream.inlineFonts).toHaveLength(names.length)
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

test('#8067 reopening a streamed font catalogue keeps a single copy of unchanged bytes', async () => {
  const retained = heapSampler()
  const first = await receive('First', 'A')
  expect(freezeOwnedDocument(first.document)).toBe(true)
  const baseline = await retained()
  const copy = await receive('Copy', 'A')
  expect(freezeOwnedDocument(copy.document)).toBe(true)
  const reopened = await retained()
  const edited = await receive('Edited', 'B')
  const changed = await retained()

  for (const id of ids) {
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
  expect(changed - reopened).toBeGreaterThan(ids.length * units * 0.75)
  expect(reopened - baseline).toBeLessThan(ids.length * units * 0.2)
})

test('#8067 mutable font catalogues are never inspected on reopen', async () => {
  const prior = await receive('First', 'A')
  Object.defineProperty(prior.document.fonts!, 'a', { get() { throw Error('unexpected read') } })
  const copy = await receive('Copy', 'B')
  expect(copy.document.fonts!.a.data.endsWith('B')).toBe(true)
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
