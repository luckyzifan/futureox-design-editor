import { parseDocumentJson } from '../document-compact-json'
import { strFromU8, unzipSync } from 'fflate'
import { expect, test } from 'vitest'
import { encode_png_rgba, export_fig_json, import_sketch_json, VectorEngine } from '../generated/design-kernel/design_kernel'
import { importFig } from '../import-fig'
import { blank, node, paint, validateDocument, type DesignDocument, type PatternTile } from '../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../kernel/binfmt'
import { translateSketchKernelDiagnostic } from '../sketch-import-warning-catalog'
import { exportSketchDocument } from './sketch'

function tiled(tile: PatternTile, width = 8, height = 4) {
  const raw = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++)
    raw.set([i % width * 27, Math.floor(i / width) * 11, i * 13 % 255, 255], i * 4)
  const image = 'data:image/png;base64,' + Buffer.from(encode_png_rgba(width, height, raw)).toString('base64')
  const doc = blank('Pattern')
  doc.schemaVersion = 38
  const rect = node('rectangle', 0, 0, 80, 72)
  rect.fills = [{ ...paint('#000000'), kind: 'image', image, tile }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  return doc
}

function render(doc: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({ pageId: doc.pages[0].id, width: 64, height: 48,
      view: { x: 0, y: 0, zoom: 1 }, transparent: true, grid: false, rasterProfile: 'figma' }))
  } finally { engine.free() }
}

function roundTrip(doc: DesignDocument) {
  const exported = exportSketchDocument(doc)
  const archive = Buffer.from(exported.base64, 'base64')
  const files = unzipSync(archive)
  const page = JSON.parse(strFromU8(files[Object.keys(files).find(k => k.startsWith('pages/') && k.endsWith('.json'))!]))
  const reopened: DesignDocument = parseDocumentJson(import_sketch_json(archive)).document
  return { exported, reopened, scale: page.layers[0].style.fills[0].patternTileScale }
}

const native: PatternTile = { mode: 'grid', size: [0, 0], offset: [0, 0] }
const tileOf = (doc: DesignDocument) => Object.values(doc.nodes).find(n => n.fills.some(f => f.tile))!.fills.find(f => f.tile)!.tile!
const periodOf = (tile: PatternTile, image: [number, number]) =>
  tile.size.map((value, axis) => (value > 0 ? value : image[axis]) * (tile.scale ?? 1))

test.each([0.5, 1, 2])('FIG to FD and Sketch keep native image tile scale %s (#3751)', scale => {
  const original = tiled({ ...native, scale })
  const fromFig = importFig(export_fig_json(JSON.stringify(original)), 'tiles.fig').document
  expect(tileOf(fromFig).scale ?? 1).toBe(scale)
  const doc = validateDocument(decodeDocumentBinary(encodeDocumentBinary(fromFig)))
  const { reopened, exported, scale: stored } = roundTrip(doc)
  expect(stored).toBe(scale)
  // Imported Sketch tiles retain the authored scale and store the unscaled
  // base cell, so Inspector scale % and exported patternTileScale agree.
  expect(tileOf(reopened).scale).toBe(scale)
  expect(tileOf(reopened).size).toEqual(scale === 1 ? [0, 0] : [8, 4])
  expect(periodOf(tileOf(reopened), [8, 4])).toEqual([8 * scale, 4 * scale])
  expect(render(reopened)).toEqual(render(doc))
  expect(exported.warnings.some(w => w.message.includes('pattern-tile-'))).toBe(false)
})

test('explicit 9 by 27 cell on a 7 by 21 bitmap survives cold reopen (#3752)', () => {
  const doc = tiled({ ...native, size: [9, 27] }, 7, 21)
  const { reopened } = roundTrip(doc)
  expect(periodOf(tileOf(reopened), [7, 21])).toEqual([9, 27])
  expect(render(reopened)).toEqual(render(doc))
})

test('Sketch imported 50% tile keeps Inspector scale and exports edited 200% (#5361)', () => {
  const source = tiled({ ...native, scale: 0.5 }, 10, 10)
  const first = exportSketchDocument(source)
  const archive = Buffer.from(first.base64, 'base64')
  const imported: DesignDocument = parseDocumentJson(import_sketch_json(archive)).document
  const tile = tileOf(imported)
  expect(tile.scale).toBe(0.5)
  expect(tile.size).toEqual([10, 10])
  expect(periodOf(tile, [10, 10])).toEqual([5, 5])
  expect(render(imported)).toEqual(render(source))

  tile.scale = 2
  expect(periodOf(tile, [10, 10])).toEqual([20, 20])
  const second = exportSketchDocument(imported)
  const archive2 = Buffer.from(second.base64, 'base64')
  const files = unzipSync(archive2)
  const page = JSON.parse(strFromU8(files[Object.keys(files).find(k => k.startsWith('pages/') && k.endsWith('.json'))!]))
  expect(page.layers[0].style.fills[0].patternTileScale).toBe(2)
  const reopened: DesignDocument = parseDocumentJson(import_sketch_json(archive2)).document
  expect(tileOf(reopened).scale).toBe(2)
  expect(periodOf(tileOf(reopened), [10, 10])).toEqual([20, 20])
  expect(render(reopened)).toEqual(render(imported))
})

test.each(['spacing', 'rotation'] as const)('report unsupported tile %s separately (#3751)', field => {
  const doc = tiled({ ...native, ...(field === 'spacing' ? { spacing: [4, 2] as [number, number] } : { rotation: 90 }) })
  const { exported } = roundTrip(doc)
  const notices = exported.warnings.filter(w => w.message.includes('pattern-tile-'))
  expect(notices).toHaveLength(1)
  expect(notices[0].message).toContain('pattern-tile-' + field + '-omitted')
  expect(translateSketchKernelDiagnostic(notices[0].message, 'zh-CN')).toContain(field === 'spacing' ? '间距' : '旋转')
  expect(translateSketchKernelDiagnostic(notices[0].message, 'en')).toContain(field)
})
