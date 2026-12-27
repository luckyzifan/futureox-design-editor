import { expect, test } from 'vitest'
import {
  commitEditedBitmapToLayer,
  fillSelectionRgba,
  parseHexRgba,
} from './bitmap-pixel-edit'
import { vectorizeBitmap } from './design-ai/bitmap-vectorize'
import { selectedImageNode } from './design-ai/image-operations'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'

test('#5848 CSS color() and display-p3 fills parse instead of becoming opaque black', () => {
  expect(parseHexRgba('color(srgb 1 0 0 / 0.5)')).toEqual([255, 0, 0, 128])
  expect(parseHexRgba('color(srgb 0 0 1)')).toEqual([0, 0, 255, 255])
  const p3 = parseHexRgba('color(display-p3 1 0 0 / 0.5)')
  expect(p3[0]).toBeGreaterThan(250)
  expect(p3[3]).toBe(128)
  expect(p3).not.toEqual([0, 0, 0, 255])
  expect(parseHexRgba('rgb(0 255 0 / 25%)')).toEqual([0, 255, 0, 64])
  const rgba = fillSelectionRgba(new Uint8ClampedArray([0, 0, 0, 255]), new Uint8Array([1]), parseHexRgba('color(srgb 1 0 0 / 0.5)'))
  expect([...rgba]).toEqual([128, 0, 0, 255])
})

test('#5848 pixel edits without a crop preserve the image fill transform and tile', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('Bitmap no crop')
  doc.schemaVersion = 14
  const rect = node('rectangle', 10, 10, 80, 80)
  const imgPaint = {
    ...paint('#ffffff'),
    kind: 'image' as const,
    image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    fit: 'cover' as const,
    transform: [0.5, 0, 0, 0.5, 0.25, 0.25] as [number, number, number, number, number, number],
    tile: { mode: 'grid' as const, size: [20, 20] as [number, number], offset: [2, 3] as [number, number] },
  }
  rect.fills = [imgPaint]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  const editedPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  try {
    expect(commitEditedBitmapToLayer(editor, { nodeId: rect.id, paintId: imgPaint.id }, editedPng)).toBe(true)
    const fill = editor.state.doc.nodes[rect.id].fills[0]
    expect(fill.image).toBe(editedPng)
    expect(fill.transform).toEqual([0.5, 0, 0, 0.5, 0.25, 0.25])
    expect(fill.tile).toEqual({ mode: 'grid', size: [20, 20], offset: [2, 3] })
  } finally {
    editor.dispose()
    interfacePreference.reset()
  }
})

test('#5848 image assistant resolves fd-raster references for the selected image', () => {
  const key = 'fd-raster:11111111-2222-4333-8444-555555555555'
  const uri = 'data:image/png;base64,AAAA'
  const doc = blank('Raster select')
  doc.schemaVersion = 28
  doc.designSystem = { ...emptySystem(), rasterAssets: { [key]: uri } }
  const rect = node('rectangle', 10, 10, 40, 40)
  rect.fills = [{ ...paint('#ffffff'), kind: 'image', image: key, fit: 'cover' }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  try {
    editor.select([rect.id])
    expect(selectedImageNode(editor)?.uri).toBe(uri)
    delete editor.state.doc.designSystem!.rasterAssets
    expect(selectedImageNode(editor)).toBeUndefined()
  } finally {
    editor.dispose()
  }
})

test('#5848 vectorize slices buckets to maxColors before palette refinement', () => {
  const width = 30, height = 1
  const data = new Uint8ClampedArray(width * height * 4)
  const colors = [[255, 0, 0], [0, 0, 255], [255, 0, 255]]
  for (let i = 0; i < width; i += 1) {
    const [r, g, b] = colors[Math.floor(i / 10)]
    data.set([r, g, b, 255], i * 4)
  }
  const result = vectorizeBitmap({ width, height, data }, { mode: 'color', maxColors: 2 })
  expect(result.palette).toHaveLength(2)
  expect(result.palette[0].color).toBe('#ff0080')
  expect(result.palette.map(entry => entry.color)).not.toContain('#ff0000')
})
