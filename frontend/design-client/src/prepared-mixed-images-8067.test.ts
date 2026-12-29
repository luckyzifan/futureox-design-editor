import { afterEach, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { immutableDocument } from './immutable-document'
import { blank, node, paint, stroke, type DesignDocument } from './model'
import { postPrepared, receivePrepared, SPECULATIVE_STAGE_CANVAS_MAX_BYTES } from './prepared-node-transfer'
import { installTestGlobals } from './test-dom'

const uri = (letter: string, size: number) => 'data:image/png;base64,' + letter.repeat(size)
const key = (index: number) => 'fd-raster:00000000-0000-4000-8000-' + String(index).padStart(12, '0')
const inline = uri('B', 600_000)
const strokeImage = uri('C', 420_000)
const shared = uri('A', 8 * 1024 ** 2)
const leading = ' '.repeat(SPECULATIVE_STAGE_CANVAS_MAX_BYTES)

function mixed(tableFirst: boolean, compact = false) {
  const layer = node('rectangle')
  layer.fills = [key(0), inline].map(image => ({ ...paint('#ffffff', 'image'), image }))
  layer.strokes = [{ ...stroke(), paint: { ...paint('#ffffff', 'image'), image: strokeImage } }]
  const doc = blank('共享与内嵌 🌎')
  doc.pages[0].children = [layer.id]
  const rasterAssets = { [key(0)]: shared }
  for (let i = 1; i <= 24; i++) rasterAssets[key(i)] = uri('D', 16)
  const designSystem = { ...emptySystem(), rasterAssets }
  const nodes = { [layer.id]: layer }
  // An unrelated short URI before the shared table cannot select the
  // wrong fragment just because it uses the same JSON key.
  const extension = { metadata: { image: uri('D', 48) } }
  const input: DesignDocument = { ...doc, ...extension, nodes, designSystem }
  const json = (compact ? ' '.repeat(25 * 1024 ** 2) : leading)
    + JSON.stringify(tableFirst ? { ...extension, designSystem, ...doc, nodes } : input) + '\n'
  const postMessage = vi.fn()
  installTestGlobals({ self: { postMessage } })
  postPrepared({ document: input, validatedJson: json }, value => value)
  const [message, options] = postMessage.mock.calls[0]
  return { ...structuredClone(message, options), input, json, layer }
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

test.each([false, true])('#8067 stream mixed paints once with the raster table first = %s', async tableFirst => {
  const { header, stream, json, layer, input } = mixed(tableFirst)
  const images: number[] = []
  let credits = 0, units = 0
  stream.port.addEventListener('message', ({ data }: MessageEvent) => {
    if (data.text) {
      credits++
      units += typeof data.text === 'string' ? data.text.length : new TextDecoder().decode(data.text).length
    }
    if (data.block) {
      const row = data.block[layer.id]
      images.push(row.fills[0].image.length, row.fills[1].image.length, row.strokes[0].paint.image.length)
    }
  })
  try {
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header, resolve, reject))
    expect(images).toEqual([key(0).length, 0, 0])
    expect(stream.text.fragments).toHaveLength(26)
    expect(units).toBe(json.length - shared.length - 24 * uri('D', 16).length)
    // Tiny gaps between table values should still share messages.
    expect(credits).toBeLessThanOrEqual(Math.ceil(units / (512 * 1024)) + 6)
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === JSON.stringify(input)).toBe(true)
    expect(layer.fills[1].image === inline).toBe(true)
    expect(layer.strokes[0].paint.image === strokeImage).toBe(true)
    expect(immutableDocument(header.document.nodes[layer.id].strokes[0].paint)).toBe(true)
  } finally { stream.port.close() }
})

test('#8067 keep the compact residual wire intact', async () => {
  const { header, stream, json, layer } = mixed(false, true)
  try {
    expect(stream.wire.parts).toHaveLength(26)
    expect(stream.text).toBeUndefined()
    expect(stream.inlineImages).toBeUndefined()
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header, resolve, reject))
    expect(header.validatedJson === json).toBe(true)
    expect(header.document.nodes[layer.id].fills[1].image === inline).toBe(true)
  } finally { stream.port.close() }
})

test.each(['missing', 'range', 'orphan', 'wrong span'])('#8067 fail before credit on %s fragment metadata', mode => {
  const { port1, port2 } = new MessageChannel()
  const header = { document: { ...blank(), designSystem: { ...emptySystem(), rasterAssets: {} } }, validatedJson: '' }
  const size = leading.length + 1
  const stream = {
    port: port1, nodeCount: 1, rasterCount: 1, text: { length: size + shared.length + 1, fragments: [size, 1] },
    inlineImages: mode === 'orphan' ? undefined : [{ row: 0, field: 'fills' as const, index: 0, start: 10, length: inline.length }],
    inlineFragment: mode === 'missing' ? undefined : mode === 'range' ? 2 : mode === 'wrong span' ? 1 : 0,
  }
  const credit = vi.spyOn(port1, 'postMessage')
  try {
    expect(() => receivePrepared(stream, header, vi.fn(), vi.fn())).toThrow(/分批/)
    expect(credit).not.toHaveBeenCalled()
    expect(header.document.nodes).toEqual({})
  } finally { port1.close(); port2.close() }
})
