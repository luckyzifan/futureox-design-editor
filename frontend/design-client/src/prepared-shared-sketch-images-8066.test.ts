import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { immutableDocument } from './immutable-document'
import { blank, node, paint, stroke } from './model'
import { postPrepared, receivePrepared } from './prepared-node-transfer'
import { sketchImageBlocks } from './prepared-sketch-images'
import { installTestGlobals } from './test-dom'

const key = 'images/图片🖌.png'
const prefix = 'data:image/png;base64,'
// Beyond the previous-document comparison limit. End just past a text block
// so the archive and paint arrive with different cut points and tail lengths.
const size = 9 * 1024 * 1024 + 128
type Header = Parameters<typeof receivePrepared>[1]

function wire(header: Header, first: boolean) {
  const doc = header.document
  return '\n' + JSON.stringify(first ? { designSystem: doc.designSystem, ...doc } : doc) + ' '
}

async function receive(first: boolean, different: boolean) {
  const data = 'A'.repeat(size - 4) + 'Ag=='
  const row = node('rectangle')
  row.id = 'photo'
  const image = prefix + (different ? data.slice(0, -4) + 'Aw==' : data)
  const fill = { ...paint('#ffffff', 'image'), image }
  if (first) row.fills = [fill]
  else row.strokes = [{ ...stroke(), paint: fill }]
  const document = { ...blank('存档'), nodes: { photo: row }, designSystem: {
    ...emptySystem(), sketchContainers: { sketchAssetImageBytes: { [key]: data } },
  } }
  document.pages[0].children = [row.id]
  const source = { document, validatedJson: '' }
  source.validatedJson = wire(source, first)
  let reply!: { header: Header; stream: Parameters<typeof receivePrepared>[0] }
  installTestGlobals({ self: { postMessage(message: typeof reply, options: StructuredSerializeOptions) {
    reply = structuredClone(message, options)
  } } })
  try { postPrepared(source, value => value) }
  finally { vi.unstubAllGlobals() }
  const { header, stream } = reply
  try {
    expect(stream.inlineImages).toHaveLength(1)
    expect(stream.sketchImages?.lengths[key]).toBe(size)
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    return header
  } finally { stream.port.close() }
}

test.each([true, false])('#8066/#8067 share identical Sketch archive and paint bytes only (archive first: %s)', async first => {
  const gc = (globalThis as { gc?: () => void }).gc ?? (() => {
    setFlagsFromString('--expose_gc')
    try { return runInNewContext('gc') as () => void }
    finally { setFlagsFromString('--no-expose_gc') }
  })()
  const retained = async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()
    return process.memoryUsage().heapUsed
  }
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
  expect(sketchImageBlocks()(body.length)!(body, true)).toBeUndefined()
})
