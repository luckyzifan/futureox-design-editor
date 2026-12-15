import { expect, test } from 'vitest'
import { blank, node, stroke, type DesignDocument } from './model'
import { layerPreviewPixelSize } from './NodeExportPanel'
import { layerPresetTarget } from './export-metadata'
import { rasterExportBounds } from './export'

function fixture(stroked: boolean) {
  const doc = blank()
  const swatch = node('rectangle', 0, 0, 180, 130)
  if (stroked) swatch.strokes = [stroke('#303344', 2)]
  doc.nodes[swatch.id] = swatch
  doc.pages[0].children = [swatch.id]
  return { doc, swatch }
}

test('#3228 the live preview reports the canvas W × H of a stroked layer, not its ink-expanded SVG viewport', () => {
  const { doc, swatch } = fixture(true)
  const target = layerPresetTarget(doc, swatch, { includeBoundingBox: false }, true)
  const box = rasterExportBounds(doc, doc.pages[0].id, target, 'svg')
  // A 2px center stroke adds one pixel of ink on every side of the export viewport.
  expect(box).toMatchObject({ width: 182, height: 132 })
  // The canvas chip measures the authored layer, so the preview caption must say 180 × 130.
  expect(layerPreviewPixelSize(doc, swatch, box, 1)).toEqual({ width: 180, height: 130 })
  // Export bounds still drive the exported file pixels.
  expect(box).toMatchObject({ width: 182, height: 132 })
})

test('#3228 unstroked layers keep the export dimensions, and slices keep their explicit viewport', () => {
  const { doc, swatch } = fixture(false)
  const target = layerPresetTarget(doc, swatch, { includeBoundingBox: false }, true)
  const box = rasterExportBounds(doc, doc.pages[0].id, target, 'svg')
  expect(box).toMatchObject({ width: 180, height: 130 })
  expect(layerPreviewPixelSize(doc, swatch, box, 1)).toEqual({ width: 180, height: 130 })
  expect(layerPreviewPixelSize(doc, swatch, box, 2)).toEqual({ width: 360, height: 260 })
  const slice = node('slice', 0, 0, 40, 24)
  doc.nodes[slice.id] = slice
  const sliceDoc = doc as DesignDocument
  expect(layerPreviewPixelSize(sliceDoc, slice, { x: 0, y: 0, width: 40, height: 24 }, 1)).toEqual({ width: 40, height: 24 })
})
