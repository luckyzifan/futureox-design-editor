// @vitest-environment jsdom
import { strFromU8, unzipSync } from 'fflate'
import { expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { export_sketch_json } from './generated/design-kernel/design_kernel'
import { blank, node, paint, validateDocument, type DesignDocument, type Paint } from './model'
import { decodeEmbeddedRasterRgba, encodePngDataUri } from './png-rgba'
import { rasterUri } from './raster-assets'
import { resizeSelectionToOriginalSize } from './bitmap-pixel-edit'
import { setSketchNodeBinding, readSketchNodeBinding } from './sketch-node-bindings'
import {
  analyzeImageSizeReduction,
  applyImageSizeReduction,
  canReduceFileSize,
  canRemoveImageBackground,
  canTrimImageTransparency,
  replaceImageWithFill,
  runHostBackgroundRemoval,
  trimImageTransparency,
} from './sketch-image-commands'
import { svgSource } from './export'
import { interfacePreference } from './interface-preference'

const RKEY = 'fd-raster:11111111-2222-4333-8444-555555555555'

function makeImage(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]): string {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      rgba.set(pixel(x, y), (y * width + x) * 4)
    }
  }
  return encodePngDataUri(width, height, rgba)
}

const noise = (x: number, y: number): [number, number, number, number] => [
  (x * 37 + y * 13) & 255,
  (x * 19 + y * 53) & 255,
  (x * 71 + y * 29) & 255,
  255,
]

function imagePaint(image: string, fit: Paint['fit'] = 'cover'): Paint {
  return { ...paint('#ffffff'), kind: 'image', image, fit }
}

test('#5361 fd-raster references work for trim, resize, background removal, reduce, SVG and validation', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  // Trim: 20x20 padded bitmap stored once in the document raster table.
  const padded = makeImage(20, 20, (x, y) =>
    x >= 4 && x < 14 && y >= 6 && y < 16 ? [240, 80, 20, 255] : [0, 0, 0, 0],
  )
  const doc = blank('FD raster edits')
  doc.schemaVersion = 28
  doc.designSystem = { ...emptySystem(), rasterAssets: { [RKEY]: padded } }
  const img = node('rectangle', 100, 50, 40, 40)
  img.fills = [imagePaint(RKEY, 'stretch')]
  doc.nodes[img.id] = img
  doc.pages[0].children = [img.id]
  const editor = new Editor(doc)
  try {
    editor.select([img.id])
    expect(canTrimImageTransparency(editor)).toBe(true)
    expect(canRemoveImageBackground(editor)).toBe(true)
    const trimmed = await trimImageTransparency(editor)
    expect(trimmed).toMatchObject({ status: 'trimmed', trimmedCount: 1 })
    const afterTrim = editor.state.doc.nodes[img.id]
    expect(editor.state.doc.nodes[img.id].fills[0].image).not.toBe(RKEY)
    const trimmedPixels = await decodeEmbeddedRasterRgba(rasterUri(editor.state.doc, afterTrim.fills[0].image!))
    expect(trimmedPixels).toMatchObject({ width: 10, height: 10 })
    editor.undo()

    // Resize to original size resolves the raster table.
    expect(await resizeSelectionToOriginalSize(editor)).toBe(true)
    expect(editor.state.doc.nodes[img.id].width).toBe(20)
    expect(editor.state.doc.nodes[img.id].height).toBe(20)
    editor.undo()

    // Background removal passes the resolved embedded data URI, never fd-raster.
    const cutout = makeImage(20, 20, () => [10, 20, 30, 255])
    const removeBackground = vi.fn(async () => ({ status: 'ok' as const, image: cutout }))
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      imageSegmentation: {
        status: vi.fn(async () => ({ status: 'ok' as const, available: true, modes: ['people', 'object'] })),
        removeBackground,
        cancel: vi.fn(async () => ({ status: 'ok' as const })),
      },
    }
    const removed = await runHostBackgroundRemoval(editor, 'people')
    expect(removed).toEqual({ status: 'ok' })
    expect(removeBackground).toHaveBeenCalledWith(expect.objectContaining({ mode: 'people', image: padded }))
    expect(editor.state.doc.nodes[img.id].fills[0].image).toBe(cutout)
  } finally {
    delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
    editor.dispose()
  }

  // Reduce / export / validation.
  const big = makeImage(160, 160, noise)
  const reduceDoc = blank('FD raster reduce')
  reduceDoc.schemaVersion = 28
  reduceDoc.designSystem = { ...emptySystem(), rasterAssets: { [RKEY]: big } }
  const box = node('rectangle', 0, 0, 20, 20)
  box.fills = [imagePaint(RKEY, 'cover')]
  reduceDoc.nodes[box.id] = box
  reduceDoc.pages[0].children = [box.id]
  const reduceEditor = new Editor(reduceDoc)
  try {
    reduceEditor.select([box.id])
    expect(canReduceFileSize(reduceEditor)).toBe(true)
    const plan = await analyzeImageSizeReduction(reduceEditor.state.doc)
    expect(plan.items).toHaveLength(1)
    expect(plan.items[0].targetWidth).toBe(40)
    expect(plan.items[0].targetHeight).toBe(40)
    const svg = svgSource(reduceEditor.state.doc, reduceDoc.pages[0].id).source
    expect(svg).not.toContain('fd-raster:')
    expect(svg).toContain('data:image/png;base64,')
    expect(
      applyImageSizeReduction(
        reduceEditor,
        plan,
        reduceEditor.state.doc,
        reduceEditor.state.version,
        reduceEditor.sessionGeneration,
      ),
    ).toBe(true)
    const reduced = await decodeEmbeddedRasterRgba(rasterUri(reduceEditor.state.doc, RKEY))
    expect(reduced).toMatchObject({ width: 40, height: 40 })
    expect(() => validateDocument(reduceEditor.authoredDocument)).not.toThrow()
  } finally {
    reduceEditor.dispose()
  }
})

test('#5361 downscale cover target uses max axis ratio (no 4x blur)', async () => {
  const doc = blank('Cover reduction')
  doc.schemaVersion = 14
  const big = makeImage(400, 400, noise)
  const box = node('rectangle', 0, 0, 20, 80)
  box.fills = [imagePaint(big, 'cover')]
  doc.nodes[box.id] = box
  doc.pages[0].children = [box.id]
  // 20x80 at 2x needs a 160x160 source for the 80px cover scale, not 40x40.
  const plan = await analyzeImageSizeReduction(doc, undefined, 2)
  expect(plan.items).toHaveLength(1)
  expect(plan.items[0]).toMatchObject({ targetWidth: 160, targetHeight: 160 })
})

test('#5361 replace image with fill clears sketchSourceBitmap and preserves non-rectangle shapes', () => {
  const png = makeImage(8, 8, () => [30, 180, 90, 255])
  const doc = blank('Replace fill')
  doc.schemaVersion = 20
  const bitmap = node('rectangle', 0, 0, 40, 40)
  bitmap.fills = [imagePaint(png, 'cover')]
  setSketchNodeBinding(doc, bitmap, 'sketchSourceBitmap', 'true')
  doc.nodes[bitmap.id] = bitmap
  doc.pages[0].children = [bitmap.id]
  const editor = new Editor(doc)
  try {
    editor.select([bitmap.id])
    expect(replaceImageWithFill(editor)).toBe(true)
    const converted = editor.state.doc.nodes[bitmap.id]
    expect(readSketchNodeBinding(editor.state.doc, converted, 'sketchSourceBitmap')).toBeUndefined()
    expect(converted.kind).toBe('rectangle')
    const bytes = export_sketch_json(JSON.stringify(editor.authoredDocument))
    const files = unzipSync(bytes)
    const pageFile = Object.keys(files).find(key => key.startsWith('pages/') && key.endsWith('.json'))!
    const page = JSON.parse(strFromU8(files[pageFile])) as { layers: Array<Record<string, unknown>> }
    expect(page.layers.every(layer => layer._class !== 'bitmap')).toBe(true)
  } finally {
    editor.dispose()
  }

  const ellipseDoc = blank('Replace fill ellipse')
  ellipseDoc.schemaVersion = 20
  const ellipse = node('ellipse', 60, 0, 40, 40)
  ellipse.fills = [imagePaint(png, 'cover')]
  ellipse.arc = { startAngle: 0, sweepAngle: Math.PI, innerRadius: 0.2 }
  setSketchNodeBinding(ellipseDoc, ellipse, 'sketchSourceBitmap', 'true')
  ellipseDoc.nodes[ellipse.id] = ellipse
  ellipseDoc.pages[0].children = [ellipse.id]
  const ellipseEditor = new Editor(ellipseDoc)
  try {
    ellipseEditor.select([ellipse.id])
    expect(replaceImageWithFill(ellipseEditor)).toBe(true)
    const convertedEllipse = ellipseEditor.state.doc.nodes[ellipse.id]
    expect(convertedEllipse.kind).toBe('ellipse')
    expect(convertedEllipse.arc).toEqual(ellipse.arc)
    expect(convertedEllipse.fills[0].fit).toBe('cover')
    expect(() => validateDocument(ellipseEditor.authoredDocument)).not.toThrow()
  } finally {
    ellipseEditor.dispose()
  }
})
