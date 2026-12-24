import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { compileSchema, decodeBinarySchema } from 'kiwi-schema'
import { deflateSync, inflateSync, zipSync } from 'fflate'
import { figArchive, importFig } from './import-fig'
import { MAX_FIG_IMAGE_DIM } from './import-fig-image'
import { validateDocument } from './model'

const BROKEN_IMAGES = new Uint8Array(readFileSync(new URL(
  '../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/broken_images.fig', import.meta.url,
)))
const NATIVE_SCHEMA_SOURCE = new Uint8Array(readFileSync(new URL(
  '../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig', import.meta.url,
)))
const canvas = figArchive(NATIVE_SCHEMA_SOURCE)['canvas.fig']
const schemaLength = new DataView(canvas.buffer, canvas.byteOffset, canvas.byteLength).getUint32(12, true)
const schemaPart = canvas.slice(16, 16 + schemaLength)
const encoder = compileSchema(decodeBinarySchema(inflateSync(schemaPart)))
const hash = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]
const hashHex = hash.map(value => value.toString(16).padStart(2, '0')).join('')

// Minimal valid PNG header (1×1 RGBA) accepted by the fail-closed image validator.
const PNG_1X1 = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
  char => char.charCodeAt(0),
)

function figWithImage(imageBytes: Uint8Array, visible = true) {
  const data = encoder.encodeMessage({
    nodeChanges: [
      { guid: { sessionID: 1, localID: 1 }, type: 'CANVAS', name: 'Page 1' },
      {
        guid: { sessionID: 1, localID: 2 }, type: 'FRAME', name: 'Frame 1',
        parentIndex: { guid: { sessionID: 1, localID: 1 }, position: 'a' }, size: { x: 200, y: 100 },
      },
      {
        guid: { sessionID: 1, localID: 3 }, type: 'RECTANGLE', name: 'Photo',
        parentIndex: { guid: { sessionID: 1, localID: 2 }, position: 'a' }, size: { x: 64, y: 64 },
        fillPaints: [{
          type: 'IMAGE', visible, opacity: 1, imageScaleMode: 'FILL',
          image: { hash, name: 'Photo' },
        }],
      },
    ],
  })
  const parts = [schemaPart, deflateSync(data)]
  const raw = new Uint8Array(12 + parts.reduce((sum, part) => sum + 4 + part.length, 0))
  const view = new DataView(raw.buffer)
  raw.set(new TextEncoder().encode('fig-kiwi'))
  view.setUint32(8, 15, true)
  let offset = 12
  for (const part of parts) {
    view.setUint32(offset, part.length, true)
    raw.set(part, offset + 4)
    offset += 4 + part.length
  }
  return zipSync({ 'canvas.fig': raw, [`images/${hashHex}`]: imageBytes })
}

test('#3783 broken_images.fig opens with placeholders and names each unusable image', () => {
  const result = importFig(BROKEN_IMAGES, 'broken_images.fig')
  validateDocument(result.document)
  expect(result.warnings).toContain('FIG 图片「IMG_1673」无法解码，已用占位填充代替')
  expect(result.warnings).toContain('FIG 图片「Checker」缺少图片资源，已用占位填充代替')
  // Packed bytes exist for IMG_1673: never report them as a missing resource.
  expect(result.warnings.some(warning => warning.includes('IMG_1673') && warning.includes('缺少图片资源'))).toBe(false)
  expect(result.warnings.some(warning => warning === 'FIG 缺少图片资源')).toBe(false)
  const nodes = Object.values(result.document.nodes)
  expect(nodes.some(node => node.name === 'Frame 1')).toBe(true)
  const fills = nodes.flatMap(node => node.fills ?? [])
  const placeholders = fills.filter(fill => fill.kind === 'solid' && fill.color === '#e5e7eb')
  expect(placeholders).toHaveLength(2)
  expect(placeholders.every(fill => fill.opacity === 1 && fill.visible === true)).toBe(true)
  expect(fills.some(fill => fill.kind === 'image')).toBe(false)
})

test('#3783 a valid embedded image still imports as an image fill without placeholder warnings', () => {
  const result = importFig(figWithImage(PNG_1X1), 'valid_image.fig')
  validateDocument(result.document)
  const photo = Object.values(result.document.nodes).find(node => node.name === 'Photo')!
  expect(photo.fills).toHaveLength(1)
  expect(photo.fills![0].kind).toBe('image')
  expect(photo.fills![0].image?.startsWith('data:image/png;base64,')).toBe(true)
  expect(result.warnings.some(warning => warning.includes('占位填充'))).toBe(false)
})

test('#3783 undecodable image bytes use a placeholder instead of rejecting the document', () => {
  const result = importFig(figWithImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), 'bad_image.fig')
  validateDocument(result.document)
  expect(result.warnings).toContain('FIG 图片「Photo」无法解码，已用占位填充代替')
  const photo = Object.values(result.document.nodes).find(node => node.name === 'Photo')!
  expect(photo.fills).toHaveLength(1)
  expect(photo.fills![0]).toMatchObject({ kind: 'solid', color: '#e5e7eb', opacity: 1, visible: true })
})

test('#3783 a hidden undecodable image is skipped with an explicit warning', () => {
  const result = importFig(figWithImage(new TextEncoder().encode('patata\n'), false), 'hidden_bad_image.fig')
  validateDocument(result.document)
  expect(result.warnings).toContain('FIG 隐藏图片填充的数据无法解码，已跳过该隐藏填充')
  const photo = Object.values(result.document.nodes).find(node => node.name === 'Photo')!
  expect(photo.fills ?? []).toHaveLength(0)
})

test('#3783 placeholder recovery degrades high-precision and oversized images per layer with warnings', () => {
  const deep = PNG_1X1.slice()
  deep[24] = 16
  const highPrecision = importFig(figWithImage(deep))
  validateDocument(highPrecision.document)
  expect(Object.values(highPrecision.document.nodes).find(node => node.name === 'Photo')!.fills).toMatchObject([{ kind: 'solid', color: '#e5e7eb' }])
  expect(highPrecision.warnings.some(warning => warning.includes('占位填充') && /16-bit|High-precision|color-managed/.test(warning))).toBe(true)
  // The dimension ceiling scales with the trusted startup memory budget the
  // process pinned (8192px floor, up to 32768px), so the exact boundary of
  // the captured ceiling is asserted instead of one stale tier's constant:
  // an image exactly at the ceiling still imports as a fill, and one pixel
  // past it degrades to the placeholder naming the limit on every host.
  const maxDimension = MAX_FIG_IMAGE_DIM
  const atLimit = PNG_1X1.slice()
  new DataView(atLimit.buffer).setUint32(16, maxDimension)
  const legal = importFig(figWithImage(atLimit))
  validateDocument(legal.document)
  expect(Object.values(legal.document.nodes).find(node => node.name === 'Photo')!.fills).toMatchObject([{ kind: 'image' }])
  expect(legal.warnings.some(warning => warning.includes('占位填充'))).toBe(false)
  const wide = PNG_1X1.slice()
  new DataView(wide.buffer).setUint32(16, maxDimension + 1)
  const oversized = importFig(figWithImage(wide))
  validateDocument(oversized.document)
  expect(Object.values(oversized.document.nodes).find(node => node.name === 'Photo')!.fills).toMatchObject([{ kind: 'solid', color: '#e5e7eb' }])
  expect(oversized.warnings.some(warning => warning.includes('占位填充') && warning.includes(String(maxDimension)))).toBe(true)
})
