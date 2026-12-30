import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, test } from 'vitest'
import { freezeOwnedDocument, immutableDocument } from './immutable-document'
import { blank, node, paint, stroke, type DesignNode, type Paint } from './model'
import { receivePrepared } from './prepared-node-transfer'

const count = 120
const units = 160 * 1024
const id = (i: number) => 'layer-' + i
function row(i: number, tail: string) {
  const layer = node(i % 4 < 2 ? 'rectangle' : 'frame')
  layer.id = id(i)
  const value = {
    ...paint('#ffffff', 'image'),
    image: 'data:image/png;base64,' + String(i).padStart(4, '0') + 'A'.repeat(units) + tail,
  }
  const fields = i % 2 ? { strokes: [{ ...stroke(), paint: value }] } : { fills: [value] }
  if (i % 4 < 2) Object.assign(layer, fields)
  else layer.instance = { componentId: 'master', overrides: { $root: fields }, propertyValues: {} }
  return layer
}

function image(layer: DesignNode, i: number) {
  const fields = layer.instance?.overrides.$root ?? layer
  return i % 2 ? (fields.strokes as DesignNode['strokes'])[0].paint.image : (fields.fills as Paint[])[0].image
}

// Exercise actual structured clones, retaining only the published rows. A
// cached source JSON or a test spy retaining messages would mask the cost.
async function receive(tail: string, rows = count) {
  const document = blank()
  const { port1, port2 } = new MessageChannel()
  port2.onmessage = ({ data: offset }: MessageEvent<number>) => {
    port2.postMessage({ offset, block: { [id(offset)]: row(offset, tail) } })
  }
  try {
    await new Promise<void>((resolve, reject) => receivePrepared(
      { nodeCount: rows, rasterCount: 0, port: port1 }, { document, validatedJson: '{}' }, resolve, reject,
    ))
    return document.nodes
  } finally {
    port2.onmessage = null
    port2.close()
  }
}

test('#8067 reopening the same inline images retains one payload while edited images remain independent', async () => {
  const gc = (globalThis as { gc?: () => void }).gc ?? (() => {
    setFlagsFromString('--expose_gc')
    try { return runInNewContext('gc') as () => void }
    finally { setFlagsFromString('--no-expose_gc') }
  })()
  async function retained() {
    // Leave the WeakRef keep-alive job and let the port discard its last message.
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()
    return process.memoryUsage().heapUsed
  }

  const first = await receive('AAAA')
  expect(freezeOwnedDocument(first)).toBe(true)
  const baseline = await retained()
  const copy = await receive('AAAA')
  expect(freezeOwnedDocument(copy)).toBe(true)
  const reopened = await retained()
  const edited = await receive('AAAB')
  const changed = await retained()
  for (let i = 0; i < count; i++) {
    const key = id(i)
    expect(immutableDocument(copy[key])).toBe(true)
    expect(copy[key] === first[key]).toBe(false)
    expect(copy[key].fills === first[key].fills).toBe(false)
    expect(image(copy[key], i) === image(first[key], i)).toBe(true)
    expect(image(edited[key], i)?.endsWith('B')).toBe(true)
    expect(image(first[key], i)?.endsWith('A')).toBe(true)
  }
  // The changed last byte forces a distinct payload for every row. Allow
  // ample space for independent row metadata and VM accounting noise.
  expect(changed - reopened).toBeGreaterThan(count * units * 0.75)
  expect(reopened - baseline).toBeLessThan(count * units * 0.2)
})

test('#8067 a previous mutable node table cannot participate in image reuse', async () => {
  const prior = await receive('AAAA', 1)
  Object.defineProperty(prior, id(0), { get() { throw Error('unexpected read') } })
  const copy = await receive('AAAB', 1)
  expect(image(copy[id(0)], 0)?.endsWith('B')).toBe(true)
})
