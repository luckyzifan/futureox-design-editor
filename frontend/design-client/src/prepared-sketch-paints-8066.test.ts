import { afterEach, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { DIRECT_IMAGE_UNITS } from './document-text-transfer'
import { immutableDocument } from './immutable-document'
import { blank, node, paint, stroke } from './model'
import { postPrepared, receivePrepared } from './prepared-node-transfer'
import { installTestGlobals } from './test-dom'

const mib = 1024 ** 2
const raster = 'fd-raster:00000000-0000-4000-8000-000000000001'
const prefix = 'data:image/png;base64,'
const image = (size: number) => ({ ...paint('#ffffff', 'image'), image: prefix + 'A'.repeat(size - prefix.length) })

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

function transfer(mode: 'archive first' | 'nodes first' | 'fragmented' | 'boundary' | 'escaped paint' | 'escaped archive') {
  const doc = blank('图片集 🖌')
  const layer = node('rectangle')
  const fill = image(5 * mib + 2)
  const edge = image(3 * mib - 2)
  layer.fills = [fill]
  layer.strokes = [{ ...stroke(), paint: edge }]
  const nodes = { [layer.id]: layer }
  doc.pages[0].children.push(layer.id)
  const archive = { 'images/图片.png': 'B'.repeat(6 * mib), 'images/thumb': 'C'.repeat(2 * mib + (mode === 'boundary' ? 0 : 4)) }
  const designSystem = {
    ...emptySystem(),
    ...(mode === 'fragmented' && { rasterAssets: { [raster]: prefix + 'D'.repeat(17 * mib) } }),
    sketchContainers: { sketchAssetImageBytes: archive },
  }
  const document = { ...doc, nodes, designSystem }
  let validatedJson = '\n' + JSON.stringify(mode === 'archive first' ? { designSystem, ...doc, nodes } : document) + ' '
  if (mode === 'escaped paint') validatedJson = validatedJson.replace('image/png', 'image\\/png')
  if (mode === 'escaped archive') validatedJson = validatedJson.replace('images/thumb', 'images\\/thumb')
  const postMessage = vi.fn()
  installTestGlobals({ self: { postMessage } })
  postPrepared({ document, validatedJson }, value => value)
  const [reply, options] = postMessage.mock.calls[0]
  return { ...structuredClone(reply, options), document, layer, validatedJson }
}

test.each(['archive first', 'nodes first', 'fragmented'] as const)(
  '#8066/#8067 bound combined Sketch and inline images on a short reply (%s)', async mode => {
    const { header, stream, validatedJson, document, layer } = transfer(mode)
    try {
      expect(header.validatedJson.length).toBe(0)
      expect(Object.keys(header.document.designSystem.sketchContainers.sketchAssetImageBytes)).toEqual([])
      expect(stream.inlineImages).toHaveLength(2)
      expect(stream.sketchImages.fragment).toBe(mode === 'fragmented' ? 1 : 0)
      const decoder = new TextDecoder()
      let cloned = 0, blocks = 0, largest = 0
      stream.port.addEventListener('message', ({ data }: MessageEvent) => {
        if (data.block) {
          const row = data.block[layer.id]
          cloned += row.fills[0].image.length + row.strokes[0].paint.image.length
        }
        if (data.text) {
          blocks++
          const units = typeof data.text === 'string' ? data.text.length : decoder.decode(data.text).length
          largest = Math.max(largest, units)
        }
      })
      await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
      expect(blocks).toBeGreaterThan(32)
      expect(largest).toBeLessThanOrEqual(512 * 1024)
      expect(cloned).toBe(0)
      expect(immutableDocument(header.document.nodes[layer.id])).toBe(true)
      expect(header.validatedJson === validatedJson).toBe(true)
      expect(JSON.stringify(header.document) === JSON.stringify(document)).toBe(true)
      expect(layer.fills[0].image.length).toBe(5 * mib + 2)
    } finally { stream.port.close() }
  },
)

test.each(['boundary', 'escaped paint', 'escaped archive'] as const)(
  '#8066 only exact spans over the joint image limit start streaming (%s)', async mode => {
    const { header, stream, document, validatedJson } = transfer(mode)
    try {
      expect(validatedJson.length).toBeGreaterThan(DIRECT_IMAGE_UNITS)
      expect(header.validatedJson === validatedJson).toBe(true)
      expect(stream.text).toBeUndefined()
      await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
      expect(JSON.stringify(header.document) === JSON.stringify(document)).toBe(true)
    } finally { stream.port.close() }
  },
)

test.each(['boundary', 'overlap'] as const)('#8067 reject a double-counted or insufficient combined image claim before credit (%s)', mode => {
  const { port1, port2 } = new MessageChannel()
  const document = blank()
  document.designSystem = { ...emptySystem(), sketchContainers: { sketchAssetImageBytes: {} } }
  const credit = vi.spyOn(port1, 'postMessage')
  const stream = {
    nodeCount: 1, rasterCount: 0, port: port1, text: { length: 20 * mib },
    inlineImages: [{ row: 0, field: 'fills' as const, index: 0, start: 100, length: 8 * mib }],
    sketchImages: { fragment: 0, start: mode === 'overlap' ? 4096 : 9 * mib,
      lengths: { 'images/file': 8 * mib + (mode === 'overlap' ? 4 : 0) } },
  }
  try {
    expect(() => receivePrepared(stream, { document, validatedJson: '' }, vi.fn(), vi.fn())).toThrow(/分批/)
    expect(credit).not.toHaveBeenCalled()
  } finally { port1.close(); port2.close() }
})

test.each(['archive', 'paint'] as const)('#8067 corrupt %s bytes cannot publish either image store', async mode => {
  const { header, stream } = transfer('nodes first')
  try {
    expect(stream.text).toBeDefined()
    const start = mode === 'paint' ? stream.inlineImages[1].start : stream.sketchImages.start + mib
    let corrupt = false
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (!corrupt && data.at >= start && data.text instanceof Uint8Array) {
        data.text[0] = 33
        corrupt = true
      }
    })
    await expect(new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))).rejects.toThrow(/分批/)
    expect(corrupt).toBe(true)
    expect(header.validatedJson).toBe('')
    expect(header.document.nodes).toEqual({})
    expect(Object.keys(header.document.designSystem.sketchContainers.sketchAssetImageBytes)).toEqual([])
  } finally { stream.port.close() }
})
