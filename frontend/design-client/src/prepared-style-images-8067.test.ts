import { afterEach, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { DIRECT_IMAGE_UNITS, ROW_MEDIA_BYTES } from './document-text-transfer'
import { blank, node, paint, stroke, type DesignDocument } from './model'
import { postPrepared, receivePrepared } from './prepared-node-transfer'
import { installTestGlobals } from './test-dom'

const uri = (length: number, tail: string) => 'data:image/png;base64,'.padEnd(length - 1, 'A') + tail
const image = (length: number, tail: string) => ({ ...paint('#444444', 'image'), image: uri(length, tail) })
const big = 1024 * 1024
const raster = 'fd-raster:00000000-0000-4000-8000-000000000001'
const styleKey = '图片"\\'
function sample(size = big, count = 16) {
  const doc = blank('样式与图层')
  const system = doc.designSystem = emptySystem()
  system.styles[styleKey] = {
    name: '横幅', kind: 'paint',
    strokes: [{ ...stroke(), paint: image(size + 4, 'S') }],
    value: [paint('#ffffff'), image(size, 'Z')],
  }
  for (let i = 0; i < count; i++) {
    system.styles['photo' + i] = { name: 'Album', kind: 'paint', value: [image(size, i % 2 ? 'X' : 'Y')] }
  }
  return doc
}
function send(document: DesignDocument, validatedJson = JSON.stringify(document)) {
  const postMessage = vi.fn()
  installTestGlobals({ self: { postMessage } })
  postPrepared({ document, validatedJson }, value => value)
  const [message, options] = postMessage.mock.calls[0]
  return structuredClone(message, options)
}
afterEach(() => { vi.unstubAllGlobals() })

test.each(['styles', 'styles first', 'nodes first', 'raster gap'])(
  '#8066 #8067 send large paint styles only in the exact text, %s', async mode => {
    const { nodes, designSystem, ...rest } = sample()
    const system = designSystem!
    if (mode !== 'styles') {
      const shape = node('rectangle')
      shape.fills = [image(DIRECT_IMAGE_UNITS + 4, 'F')]
      nodes[shape.id] = shape
      rest.pages[0].children.push(shape.id)
    }
    const doc = mode === 'raster gap'
      ? { ...rest, designSystem: { rasterAssets: { [raster]: uri(9 * big, 'R') }, ...system }, nodes }
      : mode === 'nodes first' ? { ...rest, nodes, designSystem } : { ...rest, designSystem, nodes }
    const json = JSON.stringify(doc)
    const { header, stream } = send(doc, json)
    try {
      const styles = header?.document.designSystem.styles
      expect(styles?.[styleKey].strokes[0].paint.image.length).toBe(0)
      expect(styles[styleKey].value[1].image.length).toBe(0)
      expect(styles.photo0.value[0].image.length).toBe(0)
      expect(header.validatedJson.length).toBe(0)
      expect(stream.inlineImages.length).toBe(mode === 'styles' ? 18 : 19)
      if (mode === 'raster gap') expect(stream.inlineFragment).toBe(1)
      const blocks: number[] = []
      stream.port.addEventListener('message', ({ data }: MessageEvent) => {
        if (data.text) blocks.push(data.text.length)
      })
      await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
      expect(blocks.length).toBeGreaterThan(18)
      expect(Math.max(...blocks)).toBeLessThanOrEqual(512 * 1024 + 256)
      expect(header.validatedJson === json).toBe(true)
      expect(JSON.stringify(header.document) === json).toBe(true)
      expect(JSON.stringify(doc) === json).toBe(true)
      expect(styles.photo0.value[0] === styles.photo2.value[0]).toBe(false)
    } finally { stream?.port.close() }
  },
)

test.each(['small', 'limit', 'escaped'])('#8067 leave %s paint styles on the normal header path', mode => {
  const doc = sample(mode === 'small' ? ROW_MEDIA_BYTES - 4 : DIRECT_IMAGE_UNITS / 16, 14)
  const first = doc.designSystem!.styles[styleKey]
  if (mode === 'limit') first.strokes![0].paint.image = uri(big, 'S')
  const json = JSON.stringify(doc)
  const source = mode === 'escaped' ? json.replaceAll('image/png', 'image\\/png') : json
  const reply = send(doc, source)
  try {
    expect(reply.kind).toBeUndefined()
    expect(reply.validatedJson === source).toBe(true)
    expect(JSON.stringify(reply.document) === json).toBe(true)
  } finally { reply.stream?.port.close() }
})

test.each(['wrong target', 'nonempty', 'overlap', 'bad tail', 'wrong field'])(
  '#8067 fail atomically on %s in a streamed style', async mode => {
    const { stream, header } = send(sample())
    try {
      const styles = header.document.designSystem.styles
      const last = stream.inlineImages.at(-1)
      if (mode === 'wrong target') last.row += 1
      if (mode === 'wrong field') last.field = 'strokes'
      if (mode === 'nonempty') styles.photo15.value[0].image = 'unexpected'
      if (mode === 'overlap') last.start = stream.inlineImages[0].start
      let changed = false
      stream.port.addEventListener('message', ({ data }: MessageEvent) => {
        if (mode === 'bad tail' && data.at + data.text?.length === last.start + last.length) {
          data.text[data.text.length - 1] = 33
          changed = true
        }
      })
      await expect(new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))).rejects.toThrow(/分批图片/)
      if (mode === 'bad tail') expect(changed).toBe(true)
      expect(header.validatedJson.length).toBe(0)
      expect(styles.photo0.value[0].image.length).toBe(0)
      expect(header.document.nodes).toEqual({})
    } finally { stream.port.close() }
  },
)

test('#8067 small preceding images stay in the header without hiding larger style paints', async () => {
  const doc = sample()
  const style = doc.designSystem!.styles[styleKey]
  style.strokes!.unshift({ ...stroke(), paint: image(2048, 'B') })
  style.value = [image(4096, 'C'), ...(style.value as unknown[])]
  const json = JSON.stringify(doc)
  const { header, stream } = send(doc, json)
  try {
    const copy = header?.document.designSystem.styles[styleKey]
    expect(copy?.strokes[1].paint.image.length).toBe(0)
    expect(copy.strokes[0].paint.image.length).toBe(2048)
    expect(copy.value[0].image.length).toBe(4096)
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(JSON.stringify(header.document) === json).toBe(true)
    expect(header.validatedJson === json).toBe(true)
  } finally { stream?.port.close() }
})

test('#8067 a missing style descriptor must not publish a partially restored table', async () => {
  const { header, stream } = send(sample(big, 17))
  try {
    stream.inlineImages.pop()
    await expect(new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))).rejects.toThrow(/分批图片/)
    expect(header.document.designSystem.styles.photo0.value[0].image.length).toBe(0)
    expect(header.validatedJson.length).toBe(0)
  } finally { stream.port.close() }
})
