import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, validateDocument, type Paint } from './model'
import { defaultColorSettings } from './color'
import { decodeEmbeddedRasterRgba, encodePngDataUri } from './png-rgba'
import { decodePngDataUriBytes, inspectPngColor, parsePngChunks } from './png-color-metadata'
import { bytesToBase64 } from './shared/encoding'
import { crc32 } from './shared/checksums'
import {
  analyzeImageSizeReduction,
  applyImageSizeReduction,
  canReduceFileSize,
  canTrimImageTransparency,
  trimImageTransparency,
} from './sketch-image-commands'

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length, false)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
  return out
}

function tagP3(uri: string): string {
  const bytes = decodePngDataUriBytes(uri)
  if (!bytes) throw new Error('expected PNG data URI')
  const chunks = parsePngChunks(bytes)
  if (!chunks) throw new Error('expected PNG chunks')
  const cicp = pngChunk('cICP', new Uint8Array([12, 13, 0, 1]))
  const out = new Uint8Array(bytes.length + cicp.length)
  let pos = 0
  out.set(bytes.subarray(0, 8 + chunks[0].raw.length), pos)
  pos += 8 + chunks[0].raw.length
  out.set(cicp, pos)
  pos += cicp.length
  out.set(bytes.subarray(8 + chunks[0].raw.length), pos)
  return `data:image/png;base64,${bytesToBase64(out)}`
}

function makePng(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]): string {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rgba.set(pixel(x, y), (y * width + x) * 4)
  }
  return encodePngDataUri(width, height, rgba)
}

function imagePaint(image: string, fit: Paint['fit'] = 'stretch'): Paint {
  return { ...paint('#ffffff'), kind: 'image', image, fit }
}

function p3Document(label: string) {
  const doc = blank(label)
  doc.schemaVersion = 38
  doc.rasterProfile = 'figma'
  doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
  return doc
}

test('managed Display P3 documents trim tagged 8-bit PNG transparency while preserving its cICP tag', async () => {
  const padded = tagP3(makePng(20, 20, (x, y) =>
    x >= 4 && x < 14 && y >= 6 && y < 16 ? [240, 80, 20, 255] : [0, 0, 0, 0],
  ))
  const doc = p3Document('P3 trim')
  const image = node('rectangle', 100, 50, 40, 40)
  image.fills = [imagePaint(padded)]
  doc.nodes[image.id] = image
  doc.pages[0].children = [image.id]
  const editor = new Editor(doc)
  try {
    editor.select([image.id])
    expect(canTrimImageTransparency(editor)).toBe(true)
    expect(await trimImageTransparency(editor)).toMatchObject({ status: 'trimmed', trimmedCount: 1 })
    const after = editor.state.doc.nodes[image.id]
    const trimmedUri = after.fills[0].image ?? ''
    expect(trimmedUri).toMatch(/^data:image\/png;base64,/)
    const info = inspectPngColor(decodePngDataUriBytes(trimmedUri) ?? new Uint8Array())
    expect(info?.cicp).toEqual([12, 13, 0, 1])
    expect(await decodeEmbeddedRasterRgba(trimmedUri)).toMatchObject({ width: 10, height: 10 })
    expect(validateDocument(editor.authoredDocument)).toBeTruthy()
  } finally {
    editor.dispose()
  }
})

test('managed Display P3 documents reduce tagged PNG size and keep color tags and validation', async () => {
  const big = tagP3(makePng(160, 160, (x, y) => [
    (x * 37 + y * 13) & 255,
    (x * 19 + y * 53) & 255,
    (x * 71 + y * 29) & 255,
    255,
  ]))
  const doc = p3Document('P3 reduce')
  const image = node('rectangle', 0, 0, 20, 20)
  image.fills = [imagePaint(big, 'cover')]
  doc.nodes[image.id] = image
  doc.pages[0].children = [image.id]
  const editor = new Editor(doc)
  try {
    expect(canReduceFileSize(editor)).toBe(true)
    const plan = await analyzeImageSizeReduction(editor.state.doc)
    expect(plan.items).toHaveLength(1)
    expect(plan.items[0].targetWidth).toBe(40)
    expect(plan.items[0].targetHeight).toBe(40)
    expect(applyImageSizeReduction(
      editor,
      plan,
      editor.state.doc,
      editor.sessionGeneration,
      editor.state.version,
    )).toBe(true)
    const reducedUri = editor.state.doc.nodes[image.id].fills[0].image ?? ''
    const info = inspectPngColor(decodePngDataUriBytes(reducedUri) ?? new Uint8Array())
    expect(info?.cicp).toEqual([12, 13, 0, 1])
    expect(await decodeEmbeddedRasterRgba(reducedUri)).toMatchObject({ width: 40, height: 40 })
    expect(validateDocument(editor.authoredDocument)).toBeTruthy()
  } finally {
    editor.dispose()
  }
})

test('managed color documents skip HDR cICP PNG raster re-encoding instead of losing color meaning', async () => {
  const hdr = makePng(160, 160, () => [10, 20, 30, 255])
  const bytes = decodePngDataUriBytes(hdr)
  if (!bytes) throw new Error('expected PNG')
  const chunks = parsePngChunks(bytes)
  if (!chunks) throw new Error('expected chunks')
  const pq = pngChunk('cICP', new Uint8Array([9, 16, 0, 1]))
  const tagged = new Uint8Array(bytes.length + pq.length)
  tagged.set(bytes.subarray(0, 8 + chunks[0].raw.length), 0)
  tagged.set(pq, 8 + chunks[0].raw.length)
  tagged.set(bytes.subarray(8 + chunks[0].raw.length), 8 + chunks[0].raw.length + pq.length)
  const uri = `data:image/png;base64,${bytesToBase64(tagged)}`
  const doc = p3Document('P3 HDR skip')
  const image = node('rectangle', 0, 0, 20, 20)
  image.fills = [imagePaint(uri, 'cover')]
  doc.nodes[image.id] = image
  doc.pages[0].children = [image.id]
  const plan = await analyzeImageSizeReduction(doc)
  expect(plan.items).toHaveLength(0)
})
