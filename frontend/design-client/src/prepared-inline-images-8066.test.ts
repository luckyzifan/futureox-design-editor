import { afterEach, expect, test, vi } from 'vitest'
import { blank, node, paint, stroke, validateDocument, type DesignDocument } from './model'
import { immutableDocument } from './immutable-document'
import { postPrepared, receivePrepared, SPECULATIVE_STAGE_CANVAS_MAX_BYTES } from './prepared-node-transfer'
import { installTestGlobals } from './test-dom'

const chunk = 320 * 1024
const small = chunk / 2
const prefix = 'data:image/png;base64,'
const leading = ' '.repeat(SPECULATIVE_STAGE_CANVAS_MAX_BYTES)
const image = (letter: string, size: number) => ({
  ...paint('#ffffff', 'image'), image: prefix.padEnd(size, letter),
})

function scene() {
  const document = blank('Sketch 🖌')
  const first = node('rectangle')
  first.fills = [image('A', small), image('B', chunk + 1), image('C', 3 * chunk)]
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
    expect(lengths).toEqual([small, 0, 0, 0, 0])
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

test('#8066 avoid cloning medium images again in the row stream without overpacking remaining media', async () => {
  const document = blank('图像')
  const sizes = [small + 1, 192 * 1024, 240 * 1024, chunk]
  for (let i = 0; i < 160; i++) {
    const layer = node('rectangle')
    layer.name = '图片 ' + i
    const medium = image('B', sizes[i % sizes.length])
    medium.image = medium.image.slice(0, -4) + String(i).padStart(4, '0')
    if (i % 2) layer.strokes = [{ ...stroke(), paint: medium }]
    else layer.fills = [medium]
    if (i < 6) layer.fills.push(image('A', small))
    document.nodes[layer.id] = layer
    document.pages[0].children.push(layer.id)
  }
  const original = JSON.stringify(document)
  const { header, stream } = send(document, original)
  const batches: number[] = []
  let packets = 0
  stream.port.addEventListener('message', ({ data }: MessageEvent) => {
    packets++
    if (!data.block) return
    let bytes = 0
    for (const row of Object.values<DesignDocument['nodes'][string]>(data.block)) {
      for (const fill of row.fills) bytes += fill.image?.length ?? 0
      for (const stroke of row.strokes) bytes += stroke.paint.image?.length ?? 0
    }
    batches.push(bytes)
  })
  try {
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header, resolve, reject))
    expect(batches.reduce((sum, bytes) => sum + bytes, 0)).toBe(6 * small)
    expect(Math.max(...batches)).toBeLessThanOrEqual(chunk)
    expect(batches.length).toBeLessThan(16)
    // A credit can also carry the following short gap. The first few
    // gaps include ordinary, unslotted fills and must remain separate.
    expect(packets).toBeLessThan(190)
    expect(stream.inlineImages).toHaveLength(160)
    expect(header.validatedJson === original).toBe(true)
    expect(JSON.stringify(header.document) === original).toBe(true)
    expect(JSON.stringify(document) === original).toBe(true)
  } finally { stream.port.close() }
})

test('#8067 an escaped medium image does not consume later large paints', async () => {
  const { document, first } = scene()
  first.fills[0] = image('A', small + 1)
  const original = JSON.stringify(document)
  const json = leading + original.replace('image/png;base64,A', 'image\\/png;base64,A')
  const { header, stream } = send(document, json)
  try {
    expect(stream.inlineImages).toHaveLength(4)
    expect(stream.inlineImages[0].index).toBe(1)
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header, resolve, reject))
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === original).toBe(true)
  } finally { stream.port.close() }
})

test('#8067 keep an unpaired surrogate in the gap after a medium image', async () => {
  const { document, first } = scene()
  first.fills[0] = Object.assign(image('A', small + 1), { extension: '\ud800' })
  const original = JSON.stringify(document)
  const json = leading + original.replace('\\ud800', '\ud800')
  const { header, stream } = send(document, json)
  const slot = stream.inlineImages[0]
  let stringPacket = false
  stream.port.addEventListener('message', ({ data }: MessageEvent) => {
    if (data.at === slot.start) stringPacket = typeof data.text === 'string' && data.text.includes('\ud800')
  })
  try {
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header, resolve, reject))
    expect(stringPacket).toBe(true)
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === original).toBe(true)
  } finally { stream.port.close() }
})

test.each(['quote', 'image', 'utf8', 'short'])('#8067 a corrupt paired image packet rejects before granting credit (%s)', async mode => {
  const { document, first } = scene()
  first.fills[0] = image('A', small + 1)
  const { header, stream } = send(document, leading + JSON.stringify(document))
  const slot = stream.inlineImages[0]
  const credit = vi.spyOn(stream.port, 'postMessage')
  let paired = false
  stream.port.addEventListener('message', ({ data }: MessageEvent) => {
    if (data.at !== slot.start) return
    paired = data.text.length > slot.length
    if (mode === 'quote') data.text[slot.length] = 33
    if (mode === 'image') data.text[slot.length - 1] = 33
    if (mode === 'utf8') data.text[slot.length + 1] = 255
    if (mode === 'short') data.text = data.text.slice(0, -1)
  })
  try {
    const error = await new Promise<unknown>(resolve => receivePrepared(stream, header, () => resolve(undefined), resolve))
    expect(paired).toBe(true)
    expect(error).toBeInstanceOf(Error)
    expect(credit).toHaveBeenLastCalledWith({ at: slot.start })
    expect(header.document.nodes).toEqual({})
    expect(header.validatedJson).toBe('')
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

test.each(['no text', 'bad range', 'overlap', 'duplicate paint', 'wrong row', 'unknown field', 'bad index', 'negative override', 'reversed overrides', 'duplicate override'])(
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
        : mode === 'negative override' ? [{ ...slot, override: -1 }]
        : mode === 'reversed overrides' || mode === 'duplicate override'
          ? [{ ...slot, override: 1 }, { ...slot, start: 2 * chunk, override: mode === 'reversed overrides' ? 0 : 1 }]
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

function overrideScene() {
  const { document, first, second } = scene()
  first.kind = 'frame'
  const master = node('frame')
  master.component = { variants: {}, properties: {} }
  document.nodes[master.id] = master
  document.pages[0].children.push(master.id)
  first.instance = {
    componentId: master.id, propertyValues: {},
    overrides: {
      '2': { text: '保留', fills: [image('F', small)] },
      '$root': { fills: [image('G', chunk + 12), image('H', chunk + 18)], strokes: [{ ...stroke(), paint: image('I', chunk + 24) }] },
      'child/icon': { strokes: [{ ...stroke(), paint: image('J', chunk + 30) }], metadata: { image: 'opaque' } },
    },
  }
  return { document, first, second }
}

test('#8067 stream large instance override fills and strokes once alongside ordinary paints', async () => {
  const { document, first, second } = overrideScene()
  const original = JSON.stringify(document)
  const json = leading + original
  const { header, stream } = send(document, json)
  const lengths: number[] = []
  stream.port.addEventListener('message', ({ data }: MessageEvent) => {
    const overrides = data.block?.[first.id]?.instance?.overrides
    if (!overrides) return
    for (const fields of Object.values<{ fills?: { image: string }[]; strokes?: { paint: { image: string } }[] }>(overrides)) {
      for (const fill of fields.fills ?? []) lengths.push(fill.image.length)
      for (const stroke of fields.strokes ?? []) lengths.push(stroke.paint.image.length)
    }
  })
  try {
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header, resolve, reject))
    expect(lengths).toEqual([small, 0, 0, 0, 0])
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === original).toBe(true)
    expect(JSON.stringify(document) === original).toBe(true)
    expect(immutableDocument(header.document.nodes[first.id].instance.overrides.$root.strokes[0].paint)).toBe(true)
    expect(immutableDocument(header.document.nodes[second.id].fills[0])).toBe(true)
  } finally { stream.port.close() }
})

test('#8067 an escaped override cannot hide the following ordinary image from streaming', async () => {
  const { document, first, second } = overrideScene()
  const fields = { fills: [image('G', chunk + 12)] }
  first.instance!.overrides = { $root: fields }
  const original = JSON.stringify(document)
  const json = leading + original.replace('image/png;base64,G', 'image\\/png;base64,G')
  const { header, stream } = send(document, json)
  try {
    expect(stream.inlineImages.at(-1).row).toBe(1)
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header, resolve, reject))
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === original).toBe(true)
    expect(header.document.nodes[second.id].fills[0].image === second.fills[0].image).toBe(true)
  } finally { stream.port.close() }
})

test.each(['missing override', 'wrong paint index'])('#8067 reject a %s without publishing partial rows', async mode => {
  const { document } = overrideScene()
  const { header, stream } = send(document, leading + JSON.stringify(document))
  const complete = vi.fn()
  try {
    const slot = stream.inlineImages.findLast((s: { override?: number }) => s.override !== undefined)
    expect(slot).toBeDefined()
    if (mode === 'missing override') slot.override = 99
    else slot.index++
    const error = await new Promise<unknown>(resolve => receivePrepared(stream, header, complete, resolve))
    expect(error).toBeInstanceOf(Error)
    expect(complete).not.toHaveBeenCalled()
    expect(header.document.nodes).toEqual({})
    expect(header.validatedJson).toBe('')
  } finally { stream.port.close() }
})

test.each([false, true])('#8067 a binary FD keeps instance overrides and direct strokes in wire order (same paints %s)', async same => {
  const { encodeDocumentBinary, decodeDocumentBinary } = await import('./kernel/binfmt')
  const { serializeDocumentJson } = await import('./document-compact-json')
  const document = blank()
  document.schemaVersion = 38
  const master = node('frame')
  master.component = { variants: {}, properties: {} }
  const layer = node('frame')
  const { encodePngFromRgba } = await import('./animation-export')
  const side = same ? 288 : 208
  const fill = (seed: number) => {
    const pixels = new Uint8Array(side * side * 4)
    for (let i = 0; i < pixels.length; i++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      pixels[i] = i % 4 === 3 ? 255 : seed >>> 24
    }
    const uri = prefix + Buffer.from(encodePngFromRgba(pixels, side, side)).toString('base64')
    expect(uri.length).toBeGreaterThan(same ? chunk : small)
    return { ...paint('#ffffff', 'image'), image: uri }
  }
  const border = (seed: number) => ({ ...stroke(), paint: fill(seed) })
  layer.fills = [fill(1)]
  layer.strokes = [border(2), border(3)]
  layer.instance = {
    componentId: master.id, propertyValues: {},
    overrides: { $root: { fills: [fill(same ? 1 : 4)], strokes: [border(same ? 2 : 5)] } },
  }
  document.nodes = { [master.id]: master, [layer.id]: layer }
  document.pages[0].children = [master.id, layer.id]
  const decoded = validateDocument(decodeDocumentBinary(encodeDocumentBinary(validateDocument(document))))
  const original = serializeDocumentJson(decoded)
  const json = leading + original
  const { header, stream } = send(decoded, json)
  const lengths: number[] = []
  stream.port.addEventListener('message', ({ data }: MessageEvent) => {
    const row = data.block?.[layer.id]
    if (!row) return
    for (const entry of [row, row.instance.overrides.$root]) {
      for (const paint of entry.fills) lengths.push(paint.image.length)
      for (const stroke of entry.strokes) lengths.push(stroke.paint.image.length)
    }
  })
  try {
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(lengths).toEqual([0, 0, 0, 0, 0])
    expect(header.validatedJson === json).toBe(true)
    expect(serializeDocumentJson(header.document) === original).toBe(true)
    expect(serializeDocumentJson(decoded) === original).toBe(true)
    expect(immutableDocument(header.document.nodes[layer.id].instance.overrides.$root)).toBe(true)
  } finally { stream.port.close() }
})

test.each(['split strokes', 'split overrides', 'late fill', 'duplicate trailing stroke'])(
  '#8067 reject interleaved instance image slots before credit (%s)', mode => {
    const { port1, port2 } = new MessageChannel()
    const direct = { row: 0, field: 'strokes' as const, index: 0, length: chunk + 1 }
    const override = { ...direct, override: 0 }
    const slots = mode === 'split strokes' ? [direct, override, { ...direct, index: 1 }]
      : mode === 'split overrides' ? [override, direct, { ...override, override: 1 }]
      : mode === 'late fill' ? [override, { ...direct, field: 'fills' as const }]
      : [override, direct, direct]
    const stream = {
      nodeCount: 1, port: port1, text: { length: leading.length + 1 },
      inlineImages: slots.map((slot, i) => ({ ...slot, start: 13 + 2 * chunk * i })),
    }
    const credit = vi.spyOn(port1, 'postMessage')
    try {
      expect(() => receivePrepared(stream, { document: blank(), validatedJson: '' }, vi.fn(), vi.fn())).toThrow(/分批/)
      expect(credit).not.toHaveBeenCalled()
    } finally { port1.close(); port2.close() }
  },
)

test('#8067 reject trailing stroke descriptors when the received instance is ordered last', async () => {
  const { document, first } = overrideScene()
  const { strokes, ...rest } = first
  document.nodes[first.id] = { ...rest, strokes }
  const { header, stream } = send(document, leading + JSON.stringify(document))
  const complete = vi.fn()
  let changed = false
  stream.port.addEventListener('message', ({ data }: MessageEvent) => {
    const row = data.block?.[first.id]
    if (!row) return
    const { instance, ...fields } = row
    data.block[first.id] = { ...fields, instance }
    changed = true
  })
  try {
    const error = await new Promise<unknown>(fail => receivePrepared(stream, header, complete, fail))
    expect(changed).toBe(true)
    expect(error).toBeInstanceOf(Error)
    expect(complete).not.toHaveBeenCalled()
    expect(header.document.nodes).toEqual({})
    expect(header.validatedJson).toBe('')
  } finally { stream.port.close() }
})
