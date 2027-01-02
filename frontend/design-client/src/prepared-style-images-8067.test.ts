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

// Each style fits in one media block. The initial header, unlike a node
// batch, would otherwise clone the whole collection alongside its JSON.
const thumbnail = 128 * 1024
const collectionSize = DIRECT_IMAGE_UNITS / thumbnail - 2

test.each([thumbnail, 256 * 1024])('#8067 isolate a collection of %i-unit style images on a short wire', async size => {
  const count = DIRECT_IMAGE_UNITS / size
  const doc = sample(size, count - 2)
  const json = JSON.stringify(doc)
  const { header, stream } = send(doc, json)
  try {
    expect(stream?.inlineImages?.length).toBe(count)
    expect(stream.inlineImages.every((slot: { style?: boolean }) => slot.style)).toBe(true)
    expect(header.validatedJson.length).toBe(0)
    const first = header.document.designSystem.styles[styleKey]
    expect(first.strokes[0].paint.image).toBe('')
    expect(first.value[1].image).toBe('')
    expect(header.document.designSystem.styles.photo0.value[0].image).toBe('')
    let credits = 0
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (data.text) credits++
    })
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(credits).toBe(count + 1)
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === json).toBe(true)
    expect(JSON.stringify(doc) === json).toBe(true)
  } finally { stream?.port.close() }
})

test.each(['limit', 'tiny', 'escaped'])('#8067 keep %s style collections on the ordinary path', mode => {
  const size = mode === 'tiny' ? ROW_MEDIA_BYTES / 4 : thumbnail
  const doc = sample(size, Math.ceil(DIRECT_IMAGE_UNITS / size) - (mode === 'tiny' ? 1 : 2))
  if (mode !== 'escaped') doc.designSystem!.styles[styleKey].strokes![0].paint.image = uri(size, 'S')
  const json = JSON.stringify(doc)
  const text = mode === 'escaped' ? json.replace('image/png', 'image\\/png') : json
  const message = send(doc, text)
  try {
    expect(message.stream).toBeUndefined()
    expect(message.validatedJson === text).toBe(true)
    expect(JSON.stringify(message.document) === json).toBe(true)
  } finally { message.stream?.port.close() }
})

test('#8067 an escaped thumbnail cannot return large styles to the cloned header', async () => {
  const doc = sample(thumbnail, collectionSize)
  doc.designSystem!.styles.banner = { name: 'Banner', kind: 'paint', value: [image(DIRECT_IMAGE_UNITS + 4, 'L')] }
  const json = JSON.stringify(doc)
  const text = json.replace('image/png', 'image\\/png')
  const { header, stream } = send(doc, text)
  try {
    expect(stream?.inlineImages?.length).toBe(1)
    expect(header.document.designSystem.styles.banner.value[0].image).toBe('')
    expect(header.document.designSystem.styles.photo0.value[0].image.length).toBe(thumbnail)
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(header.validatedJson === text).toBe(true)
    expect(JSON.stringify(header.document) === json).toBe(true)
  } finally { stream?.port.close() }
})

test('#8067 reject a short style collection before credit even alongside a large node', () => {
  const doc = sample(thumbnail, collectionSize)
  const shape = node('rectangle')
  shape.fills = [image(DIRECT_IMAGE_UNITS + 4, 'F')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children.push(shape.id)
  const { header, stream } = send(doc)
  try {
    const first = stream.inlineImages.find((slot: { style?: boolean }) => slot.style)
    expect(first?.length).toBe(thumbnail + 4)
    first.length -= 4
    const credit = vi.spyOn(stream.port, 'postMessage')
    expect(() => receivePrepared(stream, header, vi.fn(), vi.fn())).toThrow(/分批图片/)
    expect(credit).not.toHaveBeenCalled()
    expect(header.validatedJson.length).toBe(0)
    expect(header.document.nodes).toEqual({})
  } finally { stream?.port.close() }
})

test('#8067 reject a damaged paired thumbnail before publishing any style or row', async () => {
  const doc = sample(thumbnail, collectionSize)
  const shape = node('rectangle')
  doc.nodes[shape.id] = shape
  doc.pages[0].children.push(shape.id)
  const { header, stream } = send(doc)
  try {
    const last = stream?.inlineImages?.at(-1)
    expect(last?.length).toBe(thumbnail)
    let damaged = false
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (data.at === last.start && data.text?.length > last.length) {
        data.text[last.length - 1] = 33
        damaged = true
      }
    })
    await expect(new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))).rejects.toThrow(/分批图片/)
    expect(damaged).toBe(true)
    expect(header.document.designSystem.styles.photo0.value[0].image).toBe('')
    expect(header.validatedJson.length).toBe(0)
    expect(header.document.nodes).toEqual({})
  } finally { stream?.port.close() }
})

function splitThumbnails(stylesFirst = true) {
  // Each table stays below the direct limit. Together they exceed it by
  // just the four extra units in the first stroke.
  const half = DIRECT_IMAGE_UNITS / thumbnail / 2
  const { nodes, designSystem, ...rest } = sample(thumbnail, half - 2)
  for (let i = 0; i < half; i++) {
    const layer = node('rectangle')
    layer.fills = [image(thumbnail, i % 2 ? 'X' : 'Y')]
    nodes[layer.id] = layer
    rest.pages[0].children.push(layer.id)
  }
  return stylesFirst ? { ...rest, designSystem, nodes } : { ...rest, nodes, designSystem }
}

test.each([true, false])('#8067 stream a shared thumbnail budget in wire order (styles first %s)', async first => {
  const doc = splitThumbnails(first)
  const json = JSON.stringify(doc)
  const { header, stream } = send(doc, json)
  try {
    expect(stream?.inlineImages?.length).toBe(DIRECT_IMAGE_UNITS / thumbnail)
    expect(!!stream.inlineImages[0].style).toBe(first)
    expect(header.validatedJson.length).toBe(0)
    expect(header.document.designSystem.styles[styleKey].value[1].image).toBe('')
    let rowUnits = 0
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (data.block) for (const id of Object.keys(data.block)) rowUnits += data.block[id].fills[0].image.length
    })
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(rowUnits).toBe(0)
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === json).toBe(true)
    expect(JSON.stringify(doc) === json).toBe(true)
  } finally { stream?.port.close() }
})

test.each(['limit', 'escaped style', 'escaped row', 'raster gap'])(
  '#8067 require exact thumbnails in a single fragment (%s)', async mode => {
    const doc = splitThumbnails()
    const system = doc.designSystem!
    if (mode === 'limit') system.styles[styleKey].strokes![0].paint.image = uri(thumbnail, 'S')
    if (mode === 'raster gap') doc.designSystem = { ...system, rasterAssets: { [raster]: uri(17 * big, 'R') } }
    const json = JSON.stringify(doc)
    const start = mode === 'escaped row' ? json.indexOf('"nodes":') : 0
    const wire = mode.startsWith('escaped')
      ? json.slice(0, start) + json.slice(start).replace('image/png', 'image\\/png') : json
    const { header, stream } = send(doc, wire)
    try {
      expect(stream.inlineImages).toBeUndefined()
      expect(header.document.designSystem.styles[styleKey].value[1].image.length).toBe(thumbnail)
      await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
      expect(header.validatedJson === wire).toBe(true)
      expect(JSON.stringify(header.document) === json).toBe(true)
    } finally { stream.port.close() }
  },
)

test('#8067 reject an undersized mixed collection before the first credit', () => {
  const { header, stream } = send(splitThumbnails())
  try {
    expect(stream.inlineImages?.[0].length).toBe(thumbnail + 4)
    stream.inlineImages[0].length -= 4
    const credit = vi.spyOn(stream.port, 'postMessage')
    expect(() => receivePrepared(stream, header, vi.fn(), vi.fn())).toThrow(/分批图片/)
    expect(credit).not.toHaveBeenCalled()
    expect(header.validatedJson.length).toBe(0)
    expect(header.document.nodes).toEqual({})
  } finally { stream.port.close() }
})

function mixedPaints(layerUnits: number, styleUnits: number, archiveUnits = 0) {
  const doc = blank('图层与样式')
  const system = doc.designSystem = emptySystem()
  if (styleUnits) system.styles[styleKey] = {
    name: '混合', kind: 'paint', value: [image(styleUnits / 2, 'F')],
    strokes: [{ ...stroke(), paint: image(styleUnits / 2, 'S') }],
  }
  if (archiveUnits) system.sketchContainers = { sketchAssetImageBytes: { 'images/icon.png': 'B'.repeat(archiveUnits) } }
  if (layerUnits) {
    const row = node('rectangle')
    row.fills = [image(layerUnits, 'L')]
    doc.nodes[row.id] = row
    doc.pages[0].children.push(row.id)
  }
  return doc
}

test.each([
  { layer: 9, style: 8, archive: 0 },
  { layer: 0, style: 8, archive: 9 },
  { layer: 6, style: 6, archive: 5 },
])('#8067 count exact paints together for $layer MiB rows, $style MiB styles, $archive MiB archive', async sizes => {
  const doc = mixedPaints(sizes.layer * big, sizes.style * big, sizes.archive * big)
  const json = JSON.stringify(doc)
  const { header, stream } = send(doc, json)
  try {
    expect(stream?.inlineImages?.length).toBe(sizes.layer ? 3 : 2)
    expect(header.validatedJson.length).toBe(0)
    const styles = header.document.designSystem.styles
    expect(styles[styleKey].value[0].image.length).toBe(0)
    expect(styles[styleKey].strokes[0].paint.image.length).toBe(0)
    if (sizes.archive) expect(header.document.designSystem.sketchContainers.sketchAssetImageBytes).toEqual({})
    const rows: number[] = []
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (data.block) rows.push(data.block[doc.pages[0].children[0]].fills[0].image.length)
    })
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(rows).toEqual(sizes.layer ? [0] : [])
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === json).toBe(true)
    expect(JSON.stringify(doc) === json).toBe(true)
  } finally { stream?.port.close() }
})

test.each(['limit', 'escaped style', 'escaped row', 'video', 'sparse thumbnails'])(
  '#8067 do not budget unmatched image bytes on a short mixed wire (%s)', async mode => {
    const doc = mixedPaints(6 * big, 6 * big, (mode === 'limit' ? 4 : 5) * big)
    const row = doc.nodes[doc.pages[0].children[0]]
    if (mode === 'video') row.fills = [{ ...paint('#ffffff'), video: 'V'.repeat(6 * big) }]
    if (mode === 'sparse thumbnails') row.fills = Array.from({ length: 48 }, () => image(thumbnail, 'L'))
    const json = JSON.stringify(doc)
    const start = mode === 'escaped style' ? json.indexOf('"styles":') : json.indexOf('"nodes":')
    const wire = mode.startsWith('escaped')
      ? json.slice(0, start) + json.slice(start).replace('image/png', 'image\\/png') : json
    const reply = send(doc, wire)
    try {
      expect(reply.stream?.text).toBeUndefined()
      expect((reply.header ?? reply).validatedJson === wire).toBe(true)
      if (reply.stream) await new Promise<void>((ok, fail) => receivePrepared(reply.stream, reply.header, ok, fail))
      expect(JSON.stringify((reply.header ?? reply).document) === json).toBe(true)
    } finally { reply.stream?.port.close() }
  },
)

test('#8067 retain a standalone style stream across a raster gap without masking unmatched rows', async () => {
  const doc = mixedPaints(2 * big, 18 * big)
  const { nodes, designSystem, ...rest } = doc
  const separated = { ...rest, designSystem: { ...designSystem!, rasterAssets: { [raster]: uri(17 * big, 'R') } }, nodes }
  const json = JSON.stringify(separated)
  const { header, stream } = send(separated, json)
  try {
    expect(stream.inlineImages?.length).toBe(2)
    expect(stream.inlineFragment).toBe(0)
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === json).toBe(true)
  } finally { stream.port.close() }
})

test('#8067 corrupt final style data cannot publish a mixed archive, row or style', async () => {
  const { header, stream } = send(mixedPaints(6 * big, 6 * big, 5 * big))
  try {
    const last = stream?.inlineImages?.findLast((slot: { style?: boolean }) => slot.style)
    expect(last?.length).toBe(3 * big)
    let damaged = false
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (data.text && data.at + data.text.length === last.start + last.length) {
        data.text[data.text.length - 1] = 33
        damaged = true
      }
    })
    await expect(new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))).rejects.toThrow(/分批图片/)
    expect(damaged).toBe(true)
    expect(header.validatedJson.length).toBe(0)
    expect(header.document.nodes).toEqual({})
    expect(header.document.designSystem.sketchContainers.sketchAssetImageBytes).toEqual({})
    expect(header.document.designSystem.styles[styleKey].value[0].image.length).toBe(0)
  } finally { stream?.port.close() }
})

test.each([
  { layer: 9, style: 0, archive: 0 },
  { layer: 0, style: 9, archive: 0 },
  { layer: 3, style: 3, archive: 3 },
])('#8067 share one image allowance across rasters, $layer MiB rows, $style MiB styles and $archive MiB archive', async sizes => {
  const { nodes, designSystem, ...rest } = mixedPaints(sizes.layer * big, sizes.style * big, sizes.archive * big)
  const rasterAssets = { [raster]: uri(8 * big, 'R') }
  const doc = { ...rest, designSystem: { rasterAssets, ...designSystem! }, nodes }
  const json = JSON.stringify(doc)
  const { stream, header } = send(doc, json)
  try {
    expect(header.validatedJson.length).toBe(0)
    expect(stream.text.fragments).toHaveLength(2)
    expect(stream.text.fragments.reduce((n: number, x: number) => n + x, 0)).toBe(json.length - 8 * big)
    expect(stream.inlineImages?.length ?? 0).toBe(Number(!!sizes.layer) + (sizes.style ? 2 : 0))
    expect(!!stream.sketchImages).toBe(!!sizes.archive)
    expect(header.document.designSystem.rasterAssets).toEqual({})
    if (sizes.style) expect(header.document.designSystem.styles[styleKey].value[0].image).toBe('')
    const rows: number[] = []
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (data.block) rows.push(data.block[doc.pages[0].children[0]].fills[0].image.length)
    })
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(rows).toEqual(sizes.layer ? [0] : [])
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === json).toBe(true)
    expect(JSON.stringify(doc) === json).toBe(true)
  } finally { stream.port.close() }
})

test.each(['limit', 'escaped raster', 'escaped layer', 'archive only'])(
  '#8067 shared rasters require exact over-budget spans (%s)', async mode => {
    const doc = mode === 'archive only' ? mixedPaints(0, 0, 8 * big) : mixedPaints(4 * big, 4 * big)
    const size = (mode === 'limit' ? 8 : 9) * big
    doc.designSystem!.rasterAssets = { [raster]: uri(size, 'R') }
    const json = JSON.stringify(doc)
    const start = json.indexOf(mode === 'escaped raster' ? '"rasterAssets":' : '"nodes":')
    const wire = mode.startsWith('escaped')
      ? json.slice(0, start) + json.slice(start).replace('image/png', 'image\\/png') : json
    const { stream, header } = send(doc, wire)
    try {
      expect(stream.text).toBeUndefined()
      expect(stream.wire).toBeUndefined()
      expect(header.validatedJson === wire).toBe(true)
      await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
      expect(JSON.stringify(header.document) === json).toBe(true)
    } finally { stream.port.close() }
  },
)

test('#8067 a false raster length cannot publish the mixed image stream', async () => {
  const doc = mixedPaints(9 * big, 0)
  doc.designSystem!.rasterAssets = { [raster]: uri(8 * big, 'R') }
  const { header, stream } = send(doc)
  try {
    expect(stream.text?.fragments).toHaveLength(2)
    stream.text.length++
    await expect(new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))).rejects.toThrow(/分批/)
    expect(header.validatedJson).toBe('')
    expect(header.document.nodes).toEqual({})
    expect(header.document.designSystem.rasterAssets).toEqual({})
  } finally { stream.port.close() }
})

test.each(['at limit', 'rasters only', 'oversized gap'])('#8067 reject unqualified mixed text before granting credit (%s)', mode => {
  const { port1, port2 } = new MessageChannel()
  const document = { ...blank(), designSystem: { ...emptySystem(), rasterAssets: {} } }
  const credit = vi.spyOn(port1, 'postMessage')
  const text = { length: mode === 'at limit' ? 18 * big : 27 * big, fragments: [9 * big, big] }
  const inlineImages = [{ row: 0, field: 'fills' as const, index: 0, start: 16, length: 8 * big }]
  const stream = { port: port1, nodeCount: 1, rasterCount: 1, text,
    ...(mode !== 'rasters only' && { inlineFragment: 0, inlineImages }) }
  try {
    expect(() => receivePrepared(stream, { document, validatedJson: '' }, vi.fn(), vi.fn())).toThrow(/分批/)
    expect(credit).not.toHaveBeenCalled()
  } finally { port1.close(); port2.close() }
})
