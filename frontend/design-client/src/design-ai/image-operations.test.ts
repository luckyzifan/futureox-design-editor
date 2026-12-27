// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, defaultImageAdjust, node, paint, type Matrix } from '../model'
import { worldMatrix } from '../geometry'
import { vectorizeBitmap } from './bitmap-vectorize'
import {
  commitExpandedImage,
  commitExpandedImageContent,
  commitTracedImage,
  expandedSize,
  extractVisibleImagePixels,
} from './image-operations'
import { mirrorExpandPixels, type PixelImage } from './image-expand'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function fixture() {
  const width = 10, height = 10
  const data = new Uint8ClampedArray(width * height * 4)
  const set = (x: number, y: number, color: [number, number, number]) => {
    const offset = (y * width + x) * 4
    data[offset] = color[0]; data[offset + 1] = color[1]; data[offset + 2] = color[2]; data[offset + 3] = 255
  }
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) set(x, y, [255, 255, 255])
  for (let y = 1; y <= 4; y += 1) for (let x = 1; x <= 3; x += 1) set(x, y, [255, 0, 0])
  for (let y = 5; y <= 8; y += 1) for (let x = 6; x <= 8; x += 1) set(x, y, [0, 0, 255])
  return { width, height, data }
}

test('bitmap tracing returns one editable contour per solid region and all three mappings', () => {
  const image = fixture()
  const color = vectorizeBitmap(image, { mode: 'color', maxColors: 3 })
  expect(color.palette.length).toBe(3)
  expect(color.groups.length).toBe(3)
  expect(color.pathCount).toBe(5)
  expect(color.svg).toContain('#ff0000')
  expect(color.svg).toContain('#0000ff')
  expect(color.palette.map(entry => entry.color)).toEqual(expect.arrayContaining(['#ff0000', '#0000ff']))

  const grayscale = vectorizeBitmap(image, { mode: 'grayscale', maxColors: 3 })
  expect(grayscale.palette.length).toBe(3)
  expect(grayscale.palette.every(entry => entry.color.slice(1, 3) === entry.color.slice(3, 5) && entry.color.slice(3, 5) === entry.color.slice(5, 7))).toBe(true)
  expect(grayscale.groups.length).toBeGreaterThanOrEqual(2)

  const mono = vectorizeBitmap(image, { mode: 'mono' })
  expect(mono.palette.length).toBe(2)
  expect(mono.palette.map(entry => entry.color)).toEqual(expect.arrayContaining(['#000000', '#ffffff']))
  expect(mono.pathCount).toBeGreaterThanOrEqual(2)
})

test('a traced frame commits editable vector paths in one undo entry without changing the source', () => {
  const doc = blank('Trace QA')
  const image = node('rectangle', 20, 30, 100, 80)
  image.name = 'Source image'
  image.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', fit: 'cover' }]
  doc.nodes[image.id] = image
  doc.pages[0].children = [image.id]
  const editor = new Editor(doc)
  const sourceBefore = structuredClone(editor.state.doc.nodes[image.id])
  const result = vectorizeBitmap(fixture(), { mode: 'color', maxColors: 3 })
  const committed = commitTracedImage(editor, image, result)
  expect(committed.groupCount).toBe(3)
  const frame = editor.state.doc.nodes[committed.frameId]
  expect(frame.kind).toBe('frame')
  expect(frame.children).toHaveLength(3)
  for (const id of frame.children) {
    const path = editor.state.doc.nodes[id]
    expect(path.kind).toBe('vector')
    expect(path.network?.edges.length).toBeGreaterThan(2)
  }
  expect(editor.state.doc.nodes[image.id]).toEqual(sourceBefore)
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(editor.state.doc.nodes[committed.frameId]).toBeUndefined()
  expect(editor.state.doc.nodes[image.id]).toEqual(sourceBefore)
  editor.dispose()
})

test('expand keeps the source pixels and changes only the image canvas once', () => {
  const doc = blank('Expand QA')
  const image = node('rectangle', 10, 10, 160, 100)
  image.name = 'Poster'
  image.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', fit: 'cover' }]
  doc.nodes[image.id] = image
  doc.pages[0].children = [image.id]
  const editor = new Editor(doc)
  expect(expandedSize(160, 100, '1:1')).toEqual({ width: 160, height: 160 })
  expect(expandedSize(160, 100, '16:9')).toEqual({ width: 177.77777777777777, height: 100 })
  const committed = commitExpandedImage(editor, image, '16:9')
  const next = editor.state.doc.nodes[image.id]
  expect(next.width).toBe(177.78)
  expect(next.height).toBe(100)
  expect(next.fills[0]).toMatchObject({ kind: 'image', fit: 'contain', image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' })
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(editor.state.doc.nodes[image.id]).toMatchObject({ width: 160, height: 100 })
  expect(editor.state.doc.nodes[image.id].fills[0].fit).toBe('cover')
  expect(committed.width).toBe(177.78)
  editor.dispose()
})

test('issue #3192: commitTracedImage places traced frame beside a nested image in world space with single-step undo', () => {
  const doc = blank('Nested Trace QA')
  const parent = node('frame', 500, 300, 300, 200)
  parent.name = 'Card Frame'
  const image = node('rectangle', 20, 30, 100, 80)
  image.name = 'Nested Photo'
  image.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', fit: 'cover' }]
  parent.children = [image.id]
  doc.nodes[parent.id] = parent
  doc.nodes[image.id] = image
  doc.pages[0].children = [parent.id]
  const editor = new Editor(doc)

  const result = vectorizeBitmap(fixture(), { mode: 'color', maxColors: 3 })
  const committed = commitTracedImage(editor, image, result)
  const traced = editor.state.doc.nodes[committed.frameId]
  expect(traced).toBeTruthy()
  // World position of source is (500 + 20, 300 + 30) = (520, 330); beside it (+100 +24 gap) is (644, 330).
  expect(traced.transform).toEqual([1, 0, 0, 1, 644, 330])
  expect(worldMatrix(editor.state.doc, traced.id)).toEqual([1, 0, 0, 1, 644, 330])
  expect(editor.state.doc.pages[0].children).toEqual([parent.id, traced.id])
  expect(editor.state.doc.nodes[parent.id].children).toEqual([image.id])

  // Single-step undo removes the traced frame cleanly.
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(editor.state.doc.nodes[committed.frameId]).toBeUndefined()
  expect(editor.state.doc.pages[0].children).toEqual([parent.id])

  // Also check a 90°-rotated parent container preserves rotation and world placement.
  editor.change('Rotate Parent', draft => {
    draft.nodes[parent.id].transform = [0, 1, -1, 0, 500, 300]
  })
  const rotatedSource = editor.state.doc.nodes[image.id]
  const rotatedCommit = commitTracedImage(editor, rotatedSource, result)
  const rotatedTraced = editor.state.doc.nodes[rotatedCommit.frameId]
  // Parent maps local (20, 30) -> (500 - 30, 300 + 20) = (470, 320); local +X points along world +Y.
  expect(rotatedTraced.transform).toEqual([0, 1, -1, 0, 470, 444])
  editor.dispose()
})

function stubExpandCanvas(sourcePixels: PixelImage) {
  let encodedPixels: PixelImage | null = null
  const origCreateElement = document.createElement.bind(document)

  class StubImage {
    naturalWidth = sourcePixels.width
    naturalHeight = sourcePixels.height
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    set src(_value: string) {
      queueMicrotask(() => this.onload?.())
    }
  }
  vi.stubGlobal('Image', StubImage)

  vi.spyOn(document, 'createElement').mockImplementation((tagName: string, options?: ElementCreationOptions) => {
    if (tagName.toLowerCase() !== 'canvas') return origCreateElement(tagName, options)
    const canvas = origCreateElement('canvas', options) as HTMLCanvasElement
    const ctx = {
      clearRect: () => {},
      drawImage: () => {},
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(sourcePixels.data),
      }),
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      putImageData: (imageData: { width: number; height: number; data: Uint8ClampedArray }) => {
        encodedPixels = {
          width: imageData.width,
          height: imageData.height,
          data: new Uint8ClampedArray(imageData.data),
        }
      },
    }
    Object.defineProperty(canvas, 'getContext', {
      configurable: true,
      value: () => ctx,
    })
    Object.defineProperty(canvas, 'toDataURL', {
      configurable: true,
      value: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    })
    return canvas
  })

  return () => encodedPixels
}

function makeBorderAndCenterBitmap(size: number): PixelImage {
  const data = new Uint8ClampedArray(size * size * 4)
  const q1 = Math.floor(size / 4)
  const q3 = size - q1
  const mid = Math.floor(size / 2)
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const idx = (y * size + x) * 4
      const inCenter = x >= q1 && x < q3 && y >= q1 && y < q3
      if (!inCenter) {
        // Cropped-out outer border: pure RED
        data[idx] = 255; data[idx + 1] = 0; data[idx + 2] = 0; data[idx + 3] = 255
      } else if (x < mid) {
        // Left half of visible crop: pure GREEN
        data[idx] = 0; data[idx + 1] = 255; data[idx + 2] = 0; data[idx + 3] = 255
      } else {
        // Right half of visible crop: pure BLUE
        data[idx] = 0; data[idx + 1] = 0; data[idx + 2] = 255; data[idx + 3] = 255
      }
    }
  }
  return { width: size, height: size, data }
}

const pixelAt = (img: PixelImage, x: number, y: number) => {
  const i = (y * img.width + x) * 4
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]]
}

test('issue #3193: mirror-expanding a cropped cover image preserves adjust and keeps the visible crop intact without revealing cropped-out pixels', async () => {
  // 1. Zoomed crop (transform [2,0,0,2,-0.5,-0.5] -> visible window is center 50% only):
  //    outer RED border is cropped out and MUST NOT appear anywhere after mirror expansion.
  const bitmap = makeBorderAndCenterBitmap(40)
  const visibleZoomed = extractVisibleImagePixels(
    bitmap,
    { fit: 'cover', transform: [2, 0, 0, 2, -0.5, -0.5] },
    160,
    100,
  )
  expect(visibleZoomed.width).toBe(20)
  expect(visibleZoomed.height).toBe(20)
  const expandedZoomed = mirrorExpandPixels(visibleZoomed, 24, 20)
  for (let y = 0; y < expandedZoomed.height; y += 1) {
    for (let x = 0; x < expandedZoomed.width; x += 1) {
      const [r] = pixelAt(expandedZoomed, x, y)
      expect(r).toBe(0) // Zero RED cropped-out pixels leaked into expanded image!
    }
  }
  expect(pixelAt(expandedZoomed, 0, 10)).toEqual([0, 255, 0, 255])
  expect(pixelAt(expandedZoomed, 23, 10)).toEqual([0, 0, 255, 255])

  // 2. Full commitExpandedImageContent on a cropped cover image with transform [0.5,0,0,0.5,0.25,0.25] + adjust:
  const sourceBitmap = makeBorderAndCenterBitmap(20)
  const getEncoded = stubExpandCanvas(sourceBitmap)
  const doc = blank('Expand Crop QA')
  doc.schemaVersion = 13
  const image = node('rectangle', 10, 10, 160, 100)
  image.name = 'Cropped Cover'
  const adjust = { ...defaultImageAdjust(), exposure: 0.35, contrast: 0.2 }
  const initialTransform: Matrix = [0.5, 0, 0, 0.5, 0.25, 0.25]
  image.fills = [{
    ...paint('#ffffff'),
    kind: 'image',
    image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    fit: 'cover',
    transform: initialTransform,
    adjust,
  }]
  doc.nodes[image.id] = image
  doc.pages[0].children = [image.id]
  const editor = new Editor(doc)

  await commitExpandedImageContent(editor, image, '16:9')
  const next = editor.state.doc.nodes[image.id]
  expect(next.width).toBe(177.78)
  expect(next.height).toBe(100)
  expect(next.fills[0].fit).toBe('cover')
  expect(next.fills[0].adjust).toEqual(adjust)
  expect(next.fills[0].transform).toEqual([1, 0, 0, 1, 0, 0])

  const encoded = getEncoded()
  expect(encoded).not.toBeNull()
  // Visible working canvas for [0.5,0,0,0.5,0.25,0.25] on 20x20 is 40x40; expanded 160->177.78 is 44x40.
  expect(encoded!.width).toBe(44)
  expect(encoded!.height).toBe(40)
  // Center region preserves the original inset image pixels (green left / blue right at center, red border around it).
  expect(pixelAt(encoded!, 19, 20)).toEqual([0, 255, 0, 255])
  expect(pixelAt(encoded!, 24, 20)).toEqual([0, 0, 255, 255])
  // Outer margin matches the visible border clamped by cover (not stretching the raw 20x20 across the whole frame).
  expect(pixelAt(encoded!, 2, 20)).toEqual([255, 0, 0, 255])

  // Single-step undo restores original transform, adjust, fit, and dimensions.
  editor.undo()
  const undone = editor.state.doc.nodes[image.id]
  expect(undone.width).toBe(160)
  expect(undone.fills[0].transform).toEqual(initialTransform)
  expect(undone.fills[0].adjust).toEqual(adjust)
  expect(undone.fills[0].fit).toBe('cover')
  editor.dispose()
})

test('issue #3193: mirror-expanding a cover image with active tile preserves tile and adjust', async () => {
  const doc = blank('Expand Tile QA')
  doc.schemaVersion = 14
  const image = node('rectangle', 0, 0, 160, 100)
  const adjust = { ...defaultImageAdjust(), temperature: 0.25 }
  const tile = { mode: 'grid' as const, size: [40, 40] as [number, number], offset: [0, 0] as [number, number] }
  image.fills = [{
    ...paint('#ffffff'),
    kind: 'image',
    image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    fit: 'cover',
    adjust,
    tile,
  }]
  doc.nodes[image.id] = image
  doc.pages[0].children = [image.id]
  const editor = new Editor(doc)

  await commitExpandedImageContent(editor, image, '16:9')
  const next = editor.state.doc.nodes[image.id]
  expect(next.width).toBe(177.78)
  expect(next.height).toBe(100)
  expect(next.fills[0].tile).toEqual(tile)
  expect(next.fills[0].adjust).toEqual(adjust)
  expect(next.fills[0].image).toBe('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
  editor.dispose()
})
test('issue #4489: transparent expand clears an authored crop transform so the contained image is not distorted', () => {
  const doc = blank('Expand Transform QA')
  const image = node('rectangle', 10, 10, 160, 100)
  image.name = 'Cropped'
  image.fills = [{
    ...paint('#ffffff'),
    kind: 'image',
    image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    fit: 'cover',
    transform: [0.5, 0, 0, 0.5, 0.25, 0.25],
  }]
  doc.nodes[image.id] = image
  doc.pages[0].children = [image.id]
  const editor = new Editor(doc)
  commitExpandedImage(editor, image, '16:9')
  const next = editor.state.doc.nodes[image.id]
  expect(next.width).toBe(177.78)
  expect(next.fills[0]).toMatchObject({ kind: 'image', fit: 'contain' })
  expect(next.fills[0].transform).toEqual([1, 0, 0, 1, 0, 0])
  editor.undo()
  expect(editor.state.doc.nodes[image.id].fills[0].transform).toEqual([0.5, 0, 0, 0.5, 0.25, 0.25])
  editor.dispose()
})
