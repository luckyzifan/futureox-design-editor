import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { afterEach, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { blank, node, paint, type DesignDocument } from './model'
import { postPrepared, receivePrepared, SPECULATIVE_STAGE_CANVAS_MAX_BYTES } from './prepared-node-transfer'
import { resourceLimits } from './resource-budget'
import { planInlineFonts } from './prepared-inline-fonts'
import { installTestGlobals } from './test-dom'

const unit = 512 * 1024
const prefix = '"data":"'
const leading = ' '.repeat(SPECULATIVE_STAGE_CANVAS_MAX_BYTES)
const large = 'A'.repeat(2 * unit - 4) + '/w=='
const small = 'YWJj'

function send(document: DesignDocument, validatedJson: string) {
  const postMessage = vi.fn()
  installTestGlobals({ self: { postMessage } })
  postPrepared({ document, validatedJson }, value => value)
  const [message, options] = postMessage.mock.calls[0]
  return structuredClone(message, options)
}

function scene() {
  const doc = blank('字体 📝')
  doc.fonts = { a: { family: 'Latin', data: small }, b: { family: '繁體', data: large }, c: { family: '日本語', data: 'B'.repeat(unit) } }
  return doc
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

test.each([0, 3])('#8066 font prefixes and closing quotes can cross credit boundaries at offset %i', async offset => {
  const doc = scene()
  const original = JSON.stringify(doc)
  const start = original.indexOf(large)
  const json = leading + ' '.repeat(unit - start + offset) + original + '\n'
  const { header, stream } = send(doc, json)
  try {
    let received = 0, largest = 0
    const faces: number[] = []
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (typeof data.font === 'string') faces.push(data.font.length)
      const text = data.text instanceof Uint8Array ? new TextDecoder().decode(data.text) : data.text
      largest = Math.max(largest, text?.length ?? 0)
      received += data.font?.length ?? text?.length ?? 0
    })
    expect(header.document.fonts.a.data).toBe(small)
    expect(header.document.fonts.b.data.length).toBe(0)
    expect(header.document.fonts.c.data.length).toBe(0)
    expect(stream.inlineFonts).toEqual([
      { index: 1, start: leading.length + unit + offset, length: large.length },
      { index: 2, start: json.indexOf('BBBBBB'), length: unit },
    ])
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(received).toBe(json.length)
    expect(faces).toEqual([large.length, unit])
    expect(largest).toBeLessThanOrEqual(unit)
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === original).toBe(true)
    expect(JSON.stringify(doc) === original).toBe(true)
  } finally { stream.port.close() }
})

test.each(['before', 'between', 'after'])('#8067 restore fonts and isolated paints with shared rasters %s the tables', async order => {
  const doc = scene()
  const key = 'fd-raster:00000000-0000-4000-8000-000000000001'
  const image = 'data:image/png;base64,' + 'D'.repeat(unit)
  const layer = node('rectangle')
  layer.fills = [{ ...paint('#ffffff', 'image'), image }]
  doc.nodes[layer.id] = layer
  doc.pages[0].children.push(layer.id)
  doc.designSystem = { ...emptySystem(), rasterAssets: { [key]: 'data:image/png;base64,' + 'A'.repeat(8 * 1024 ** 2) } }
  const front = order === 'before' ? { designSystem: doc.designSystem }
    : order === 'between' ? { fonts: doc.fonts, designSystem: doc.designSystem } : {}
  const json = leading + JSON.stringify(Object.assign(front, doc))
  const { header, stream } = send(doc, json)
  try {
    expect(stream.inlineFonts).toHaveLength(2)
    expect(stream.inlineImages).toHaveLength(1)
    expect(stream.text.fragments).toHaveLength(2)
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === JSON.stringify(doc)).toBe(true)
  } finally { stream.port.close() }
})

test.each(['direct', 'escaped'])('#8066 preserve the original font in a %s wire', async mode => {
  const doc = scene()
  delete doc.fonts!.c
  const original = JSON.stringify(doc)
  const json = mode === 'direct' ? original : leading + original.replace('/w==', '\\/w==')
  const reply = send(doc, json)
  const { stream } = reply, header = reply.header ?? reply
  try {
    expect(stream?.inlineFonts).toBeUndefined()
    if (stream) await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(header.document.fonts.b.data === large).toBe(true)
    expect(header.validatedJson === json).toBe(true)
  } finally { stream?.port.close() }
})

test.each(['wrong slot', 'overlap', 'length', 'over cap', 'duplicate', 'extra field', 'short chunked', 'host cap'])('#8067 reject %s font metadata before credit', mode => {
  const { port1, port2 } = new MessageChannel()
  const doc = scene()
  doc.fonts!.b.data = doc.fonts!.c.data = ''
  const item = { index: 1, start: 500, length: unit }
  const next = { index: 2, start: 2 * unit, length: unit }
  if (mode === 'wrong slot') item.index = 0
  if (mode === 'overlap') next.start = unit
  if (mode === 'length') next.length = leading.length
  if (mode === 'over cap') next.length = 16 * 1024 ** 2 + 4
  if (mode === 'short chunked') Object.assign(next, { chunked: true })
  if (mode === 'host cap') Object.assign(next, { length: Math.ceil(resourceLimits().maxDocumentFontBytes / 3) * 4 + 4, chunked: true })
  if (mode === 'duplicate') next.index = 1
  if (mode === 'extra field') Object.assign(next, { key: 'c' })
  const length = mode === 'host cap' ? Math.max(leading.length + 1, next.start + next.length + 100) : leading.length + 1
  const stream = { nodeCount: 0, rasterCount: 0, port: port1, text: { length }, inlineFonts: [item, next] }
  const credit = vi.spyOn(port1, 'postMessage')
  try {
    expect(() => receivePrepared(stream, { document: doc, validatedJson: '' }, vi.fn(), vi.fn())).toThrow(/分批/)
    expect(credit).not.toHaveBeenCalled()
  } finally { port1.close(); port2.close() }
})

test.each(['prefix', 'alphabet', 'padding', 'end', 'short', 'wrong packet'])('#8067 malformed streamed font %s cannot publish a partial document', async mode => {
  const doc = scene()
  const { header, stream } = send(doc, leading + JSON.stringify(doc))
  const done = vi.fn()
  try {
    expect(stream.inlineFonts).toHaveLength(2)
    const slot = stream.inlineFonts[1]
    const at = slot.start + (mode === 'prefix' ? -prefix.length : mode === 'end' ? slot.length : 42)
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (data.at === slot.start && mode === 'short') data.font = data.font.slice(1)
      if (data.at === slot.start && mode === 'wrong packet') { data.text = data.font; delete data.font }
      if (typeof data.font === 'string' && data.at === slot.start && (mode === 'padding' || mode === 'alphabet')) {
        const i = at - data.at
        data.font = data.font.slice(0, i) + (mode === 'padding' ? '=' : '!') + data.font.slice(i + 1)
      }
      if (data.text instanceof Uint8Array && data.at <= at && at < data.at + data.text.length) {
        const block = new TextDecoder().decode(data.text)
        data.text[new TextEncoder().encode(block.slice(0, at - data.at)).length] = 33
      }
    })
    const error = await new Promise<unknown>(fail => receivePrepared(stream, header, done, fail))
    expect(error).toBeInstanceOf(Error)
    expect(done).not.toHaveBeenCalled()
    expect(header.document.fonts.b.data).toBe('')
    expect(header.validatedJson).toBe('')
  } finally { stream.port.close() }
})

test('#8067 rejecting a later node cannot expose reconstructed fonts', async () => {
  const doc = scene()
  const layer = node('rectangle')
  doc.nodes[layer.id] = layer
  doc.pages[0].children.push(layer.id)
  const { header, stream } = send(doc, leading + JSON.stringify(doc))
  const complete = vi.fn()
  try {
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (data.block) data.block[layer.id].id = 'wrong'
    })
    const error = await new Promise<unknown>(fail => receivePrepared(stream, header, complete, fail))
    expect(error).toBeInstanceOf(Error)
    expect(complete).not.toHaveBeenCalled()
    expect(header.document.fonts.b.data).toBe('')
    expect(header.document.nodes).toEqual({})
    expect(header.validatedJson).toBe('')
  } finally { stream.port.close() }
})

test('#8066 small fonts stay direct and oversized fonts never request a whole-face packet', () => {
  const threshold = 320 * 1024
  const plan = (size: number) => {
    const face = { family: 'Control', data: 'A'.repeat(size) }
    return planInlineFonts([prefix + face.data + '"'], { face }, threshold)
  }
  expect(plan(threshold)).toBeUndefined()
  const limit = 16 * 1024 ** 2
  expect(plan(limit)?.slots[0]).toEqual({ index: 0, start: prefix.length, length: limit })
  expect(plan(limit + 4)?.slots[0]).toEqual({ index: 0, start: prefix.length, length: limit + 4, chunked: true })
})

test('#8067 a large embedded CJK font travels only once and in bounded credits', async () => {
  const bytes = readFileSync(new FileURL('../public/fonts/NotoSansSC.ttf', import.meta.url))
  const data = bytes.toString('base64')
  expect(data.length).toBeGreaterThan(16 * 1024 ** 2)
  const doc = scene()
  doc.fonts = {
    ...doc.fonts, explicit: { family: 'Noto Sans SC', data },
    following: { family: 'After', data: 'C'.repeat(10 * 1024 ** 2) },
  }
  const json = JSON.stringify(doc)
  const { header, stream } = send(doc, json)
  try {
    const start = json.indexOf(data)
    const packets: number[] = []
    stream.port.addEventListener('message', ({ data: message }: MessageEvent) => {
      if (message.at >= start && message.at < start + data.length) packets.push(message.font?.length ?? 0)
    })
    const headerBytes = header.document.fonts.explicit.data.length
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(headerBytes).toBe(0)
    expect(packets.length).toBe(Math.ceil(data.length / unit))
    expect(Math.max(...packets)).toBe(unit)
    expect(packets.reduce((a, b) => a + b, 0)).toBe(data.length)
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === json).toBe(true)
    expect(Buffer.from(header.document.fonts.explicit.data, 'base64').equals(bytes)).toBe(true)
  } finally { stream.port.close() }
})

test.each(['short', 'oversized', 'padding', 'alphabet', 'offset', 'tail', 'quote'])(
  '#8067 reject a bad large font continuation before further credit (%s)', async mode => {
    const doc = blank()
    const size = 16 * 1024 ** 2 + 4
    doc.fonts = { a: { family: 'CJK', data: 'A'.repeat(size - 4) + '/w==' } }
    const { header, stream } = send(doc, JSON.stringify(doc) + leading)
    const credit = vi.spyOn(stream.port, 'postMessage')
    const done = vi.fn()
    try {
      const slot = stream.inlineFonts[0]
      expect(slot.chunked).toBe(true)
      const at = slot.start + (mode === 'tail' ? size - 4 : mode === 'quote' ? size : unit)
      stream.port.addEventListener('message', ({ data }: MessageEvent) => {
        if (data.at !== at) return
        if (mode === 'short') data.font = data.font.slice(1)
        if (mode === 'oversized') data.font += 'AAAA'
        if (mode === 'padding') data.font = data.font.slice(0, -1) + '='
        if (mode === 'alphabet') data.font = '!' + data.font.slice(1)
        if (mode === 'offset') data.at--
        if (mode === 'tail') data.font = 'A=A='
        if (mode === 'quote') data.text[0] = 33
      })
      const error = await new Promise<unknown>(fail => receivePrepared(stream, header, done, fail))
      expect(error).toBeInstanceOf(Error)
      expect(credit).toHaveBeenLastCalledWith({ at })
      expect(done).not.toHaveBeenCalled()
      expect(header.document.fonts.a.data).toBe('')
      expect(header.validatedJson).toBe('')
    } finally { stream.port.close() }
  },
)

test.each(['direct', 'rows', 'elided'])('#8067 a large CJK face stays out of the %s header even with a short residual wire', async mode => {
  const bytes = readFileSync(new FileURL('../public/fonts/NotoSansSC.ttf', import.meta.url))
  const data = bytes.toString('base64')
  const doc = blank('字体')
  const key = 'fd-raster:00000000-0000-4000-8000-000000000001'
  if (mode !== 'direct') {
    const uri = 'data:image/png;base64,' + 'D'.repeat((mode === 'elided' ? 20 : 1) * unit)
    doc.designSystem = { ...emptySystem(), rasterAssets: { [key]: uri } }
    const layer = node('rectangle')
    layer.fills = [{ ...paint('#ffffff', 'image'), image: key }]
    doc.nodes[layer.id] = layer
    doc.pages[0].children.push(layer.id)
  }
  doc.fonts = { face: { family: 'Noto Sans SC', data } }
  const json = JSON.stringify(doc)
  expect(json.length > leading.length).toBe(mode === 'elided')
  const reply = send(doc, json)
  const { stream } = reply, header = reply.header ?? reply
  try {
    expect(header.document.fonts.face.data.length).toBe(0)
    expect(header.validatedJson.length).toBe(0)
    expect(stream.wire).toBeUndefined()
    expect(stream.inlineFonts[0].chunked).toBe(true)
    expect(!!stream.text.fragments).toBe(mode === 'elided')
    let received = 0, largest = 0
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (typeof data.font !== 'string') return
      received += data.font.length
      largest = Math.max(largest, data.font.length)
    })
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(received).toBe(data.length)
    expect(largest).toBe(unit)
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === json).toBe(true)
    expect(Buffer.from(header.document.fonts.face.data, 'base64').equals(bytes)).toBe(true)
  } finally { stream?.port.close() }
})

test('#8067 the exact single-face limit still permits direct canvas staging', () => {
  const doc = blank()
  doc.fonts = { a: { family: 'Control', data: 'A'.repeat(16 * 1024 ** 2) } }
  const json = JSON.stringify(doc)
  const reply = send(doc, json)
  try {
    expect(reply.stream).toBeUndefined()
    expect(reply.validatedJson === json).toBe(true)
  } finally { reply.stream?.port.close() }
})

test.each([false, true])('#8067 a short text stream without a large face is rejected before credit (single face %s)', withFace => {
  const { port1, port2 } = new MessageChannel()
  const doc = blank()
  if (withFace) doc.fonts = { a: { family: 'Control', data: '' } }
  const stream = { nodeCount: 0, rasterCount: 0, port: port1, text: { length: unit + 1000 },
    inlineFonts: withFace ? [{ index: 0, start: 500, length: unit }] : undefined }
  const credit = vi.spyOn(port1, 'postMessage')
  try {
    expect(() => receivePrepared(stream, { document: doc, validatedJson: '' }, vi.fn(), vi.fn())).toThrow(/分批文本/)
    expect(credit).not.toHaveBeenCalled()
  } finally { port1.close(); port2.close() }
})

test.each(['direct', 'rows', 'elided', 'long'])('#8067 chunk a large catalogue of individually smaller faces (%s)', async mode => {
  const doc = blank('字体目录')
  const faces = ['notosanstc/NotoSansTC-Variable.ttf', 'notoserif/NotoSerif-Variable.ttf']
    .map(path => readFileSync(new FileURL('../public/fonts/' + path, import.meta.url)).toString('base64'))
  // Include a face that fits one credit between two multi-credit faces.
  const values = [faces[0], 'A'.repeat(unit - 4) + 'AQ==', faces[1]]
  doc.fonts = Object.fromEntries(values.map((data, i) => ['f' + i, { family: 'Face ' + i, data }]))
  if (mode === 'rows' || mode === 'elided') {
    const key = 'fd-raster:00000000-0000-4000-8000-000000000001'
    const uri = 'data:image/png;base64,' + 'D'.repeat(mode === 'rows' ? unit : 32 * unit)
    doc.designSystem = { ...emptySystem(), rasterAssets: { [key]: uri } }
  }
  const json = (mode === 'long' ? leading : '') + JSON.stringify(doc)
  const reply = send(doc, json)
  const { stream } = reply, header = reply.header ?? reply
  try {
    expect(Math.max(...values.map(value => value.length))).toBeLessThan(16 * 1024 ** 2)
    expect(Object.values<{ data: string }>(header.document.fonts).map(face => face.data.length)).toEqual([0, 0, 0])
    expect(header.validatedJson.length).toBe(0)
    expect(stream.wire).toBeUndefined()
    expect(!!stream.text.fragments).toBe(mode === 'elided')
    const packets: number[] = []
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (typeof data.font === 'string') packets.push(data.font.length)
    })
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(Math.max(...packets)).toBe(unit)
    expect(packets.reduce((n, size) => n + size, 0)).toBe(values.reduce((n, face) => n + face.length, 0))
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === JSON.stringify(doc)).toBe(true)
    expect(doc.fonts!.f0.data === faces[0]).toBe(true)
  } finally { stream?.port.close() }
})

test('only matching font spans count toward the direct catalogue limit', () => {
  const doc = blank()
  doc.fonts = {
    a: { family: 'First', data: 'A'.repeat(16 * unit) },
    b: { family: 'Second', data: 'B'.repeat(16 * unit) },
  }
  for (const escaped of [false, true]) {
    if (escaped) doc.fonts.b.data += '/w=='
    const json = JSON.stringify(doc).replace('/w==', '\\/w==')
    const reply = send(doc, json)
    try {
      expect(reply.stream).toBeUndefined()
      expect(reply.validatedJson === json).toBe(true)
    } finally { reply.stream?.port.close() }
  }
})

test('a sender cannot request a whole face from a chunked catalogue', () => {
  const { port1, port2 } = new MessageChannel()
  const document = blank()
  document.fonts = { a: { family: 'One', data: '' }, b: { family: 'Two', data: '' } }
  const inlineFonts = [
    { index: 0, start: 120, length: 18 * unit, chunked: true as const },
    { index: 1, start: 19 * unit, length: 16 * unit },
  ]
  const stream = { port: port1, nodeCount: 0, rasterCount: 0, text: { length: 36 * unit }, inlineFonts }
  const credit = vi.spyOn(port1, 'postMessage')
  try {
    expect(() => receivePrepared(stream, { document, validatedJson: '' }, vi.fn(), vi.fn())).toThrow(/分批字体/)
    expect(credit).not.toHaveBeenCalled()
  } finally { port1.close(); port2.close() }
})

test('a corrupt continuation of the second face cannot publish the first face', async () => {
  const doc = blank()
  doc.fonts = { a: { family: 'One', data: 'A'.repeat(18 * unit) }, b: { family: 'Two', data: 'B'.repeat(16 * unit) } }
  const { header, stream } = send(doc, JSON.stringify(doc))
  const done = vi.fn()
  try {
    const at = stream.inlineFonts[1].start + unit
    const credit = vi.spyOn(stream.port, 'postMessage')
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (data.at === at) data.font = '!' + data.font.slice(1)
    })
    const error = await new Promise<Error>(fail => receivePrepared(stream, header, done, fail))
    expect(error.message).toMatch(/分批字体/)
    expect(credit).toHaveBeenLastCalledWith({ at })
    expect(done).not.toHaveBeenCalled()
    expect(header.document.fonts.a.data).toBe('')
    expect(header.validatedJson).toBe('')
  } finally { stream.port.close() }
})

test('an escaped medium face cannot swallow a later oversized face in a short wire', async () => {
  const doc = blank()
  doc.fonts = {
    a: { family: 'First', data: 'A'.repeat(unit - 4) + '/w==' },
    b: { family: 'Second', data: 'B'.repeat(33 * unit) },
  }
  const json = JSON.stringify(doc).replace('/w==', '\\/w==')
  const { header, stream } = send(doc, json)
  try {
    expect(stream.inlineFonts.map((face: { index: number }) => face.index)).toEqual([1])
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === JSON.stringify(doc)).toBe(true)
  } finally { stream.port.close() }
})
