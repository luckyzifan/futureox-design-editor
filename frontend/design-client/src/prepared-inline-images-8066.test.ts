import { afterEach, expect, test, vi } from 'vitest'
import { blank, node, paint, stroke, type DesignDocument } from './model'
import { immutableDocument } from './immutable-document'
import { postPrepared, receivePrepared, SPECULATIVE_STAGE_CANVAS_MAX_BYTES } from './prepared-node-transfer'
import { installTestGlobals } from './test-dom'

const chunk = 320 * 1024
const prefix = 'data:image/png;base64,'
const leading = ' '.repeat(SPECULATIVE_STAGE_CANVAS_MAX_BYTES)
const image = (letter: string, size: number) => ({
  ...paint('#ffffff', 'image'), image: prefix.padEnd(size, letter),
})

function scene() {
  const document = blank('Sketch 🖌')
  const first = node('rectangle')
  first.fills = [image('A', chunk), image('B', chunk + 1), image('C', 3 * chunk)]
  first.strokes = [{ ...stroke(), paint: image('D', 2 * chunk) }]
  const second = node('rectangle')
  second.fills = [image('E', 4 * chunk)]
  document.nodes = { [first.id]: first, [second.id]: second }
  document.pages[0].children = [first.id, second.id]
  return { document, first, second }
}

function send(document: DesignDocument, validatedJson: string) {
  const postMessage = vi.fn()
  installTestGlobals({ self: { postMessage } })
  postPrepared({ document, validatedJson }, value => value)
  const [message, options] = postMessage.mock.calls[0]
  return structuredClone(message, options)
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

test('#8066 reuse exact inline fills and strokes from the streamed JSON before freezing each row', async () => {
  const { document, first, second } = scene()
  const original = JSON.stringify(document)
  // Split the first slotted image's key across two 512 Ki-unit blocks.
  const units = 512 * 1024
  const padding = (units + 3 - original.indexOf(prefix + 'B') % units) % units
  const json = leading + ' '.repeat(padding) + original + '\n'
  const { header, stream } = send(document, json)
  const lengths: number[] = []
  const starts: number[] = []
  stream.port.addEventListener('message', ({ data }: MessageEvent) => {
    if (data.text instanceof Uint8Array) starts.push(data.at)
    if (!data.block) return
    for (const row of Object.values<DesignDocument['nodes'][string]>(data.block)) {
      for (const fill of row.fills) lengths.push(fill.image?.length ?? 0)
      for (const stroke of row.strokes) lengths.push(stroke.paint.image?.length ?? 0)
    }
  })
  try {
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header, resolve, reject))
    expect(lengths).toEqual([chunk, 0, 0, 0, 0])
    // A slice of a decoded block containing Chinese text can keep an
    // entire ASCII base64 image in two-byte storage in V8.
    for (const { start, length } of stream.inlineImages) {
      expect(starts).toContain(start)
      expect(starts).toContain(start + length)
    }
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === original).toBe(true)
    expect(JSON.stringify(document) === original).toBe(true)
    expect(immutableDocument(header.document.nodes[first.id].strokes[0].paint)).toBe(true)
    expect(immutableDocument(header.document.nodes[second.id].fills[0])).toBe(true)
  } finally { stream.port.close() }
})

test.each(['direct', 'escaped'])('#8066 keep authored image data when the wire uses %s encoding', async mode => {
  const { document } = scene()
  const original = JSON.stringify(document)
  const json = mode === 'direct' ? original : leading + original.replaceAll('image/png', 'image\\/png')
  const { header, stream } = send(document, json)
  try {
    expect(stream.inlineImages).toBeUndefined()
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header, resolve, reject))
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === original).toBe(true)
  } finally { stream.port.close() }
})

test.each(['no text', 'bad range', 'overlap', 'duplicate paint', 'wrong row', 'unknown field', 'bad index'])(
  '#8066 reject malformed inline image spans before requesting text (%s)', mode => {
    const { port1, port2 } = new MessageChannel()
    const slot = { row: 0, field: 'fills', index: 0, start: 13, length: chunk + 1 }
    if (mode === 'bad range') slot.start = leading.length
    if (mode === 'wrong row') slot.row = 1
    if (mode === 'unknown field') slot.field = 'other'
    if (mode === 'bad index') slot.index = -1
    const stream = {
      nodeCount: 1, port: port1, rasterCount: 0,
      text: mode === 'no text' ? undefined : { length: leading.length + 1 },
      inlineImages: mode === 'overlap' ? [slot, slot]
        : mode === 'duplicate paint' ? [slot, { ...slot, start: 2 * chunk }] : [slot],
    }
    const header = { document: blank(), validatedJson: mode === 'no text' ? '{}' : '' }
    const credit = vi.spyOn(port1, 'postMessage')
    try {
      expect(() => receivePrepared(stream as Parameters<typeof receivePrepared>[0], header, vi.fn(), vi.fn())).toThrow(/分批/)
      expect(credit).not.toHaveBeenCalled()
      expect(header.document.nodes).toEqual({})
    } finally { port1.close(); port2.close() }
  },
)

test.each(['index', 'position'])('#8067 a mismatched image %s cannot publish a partial graph', async mode => {
  const { document } = scene()
  const { header, stream } = send(document, leading + JSON.stringify(document))
  const complete = vi.fn()
  try {
    expect(stream.inlineImages).toBeDefined()
    if (mode === 'index') stream.inlineImages[0].index = 0
    else stream.inlineImages[0].start--
    const error = await new Promise<unknown>(resolve => receivePrepared(stream, header, complete, resolve))
    expect(error).toBeInstanceOf(Error)
    expect(complete).not.toHaveBeenCalled()
    expect(header.document.nodes).toEqual({})
    expect(header.validatedJson).toBe('')
  } finally { stream.port.close() }
})

test('#8067 reject a corrupt continuation before crediting the next text block', async () => {
  const { document } = scene()
  const { header, stream } = send(document, leading + JSON.stringify(document))
  const slot = stream.inlineImages[1]
  const corruptAt = slot.start + 512 * 1024
  const complete = vi.fn()
  const credit = vi.spyOn(stream.port, 'postMessage')
  stream.port.addEventListener('message', ({ data }: MessageEvent) => {
    if (data.at === corruptAt) data.text[data.text.length - 1] = 33
  })
  try {
    const error = await new Promise<unknown>(resolve => receivePrepared(stream, header, complete, resolve))
    expect(error).toBeInstanceOf(Error)
    expect(credit).toHaveBeenLastCalledWith({ at: corruptAt })
    expect(complete).not.toHaveBeenCalled()
    expect(header.document.nodes).toEqual({})
    expect(header.validatedJson).toBe('')
  } finally { stream.port.close() }
})
