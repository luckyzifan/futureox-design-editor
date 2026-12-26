import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultImageAdjust, node, paint, type Matrix, type Paint } from './model'
import {
  applyImageFillMode,
  canFillNodeWithPlacedImage,
  cancelImageCropEdit,
  cancelImageCropSession,
  clearPlaceImageQueue,
  closeImageCrop,
  commitImageCropEdit,
  consumeNextPlaceImage,
  commitNextPlaceImage,
  enqueuePlaceImages,
  fillNodeWithPlacedImage,
  IMAGE_ADJUST_FIELDS,
  imageCropSnapshot,
  imageFillMode,
  isPlaceQueueCurrent,
  placeImageAtPoint,
  placeImageInRect,
  placeImageSnapshot,
  previewImageCrop,
  requestImageCrop,
  resizeCropBounds,
  replaceImageFill,
  updateImageAdjustField,
} from './image-editing'
import { allParents, worldMatrix } from './geometry'
import { boxFromPoints } from './ImageCropAndPlaceOverlay'
import { flipImageTransform, materializedImageTransform, panImageTransform, rotateImageTransform } from './image-crop'

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+fX8AAAAASUVORK5CYII='

const editors: Editor[] = []
afterEach(() => {
  editors.forEach(editor => cancelImageCropEdit(editor))
  closeImageCrop()
  clearPlaceImageQueue()
  editors.splice(0).forEach(e => e.dispose())
})

function makeEditor() {
  const doc = blank('ImageEditing')
  const rect = node('rectangle', 20, 30, 200, 120)
  rect.fills = [{ ...paint('#ffffff'), kind: 'image', image: PNG_1X1, fit: 'cover' }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  editor.select([rect.id])
  editors.push(editor)
  return { editor, rect }
}

describe('image-editing (#1927)', () => {
  test('4-state Fill/Fit/Crop/Tile mode transitions keep canonical Paint fields clean', () => {
    const base: Paint = { ...paint('#ffffff'), kind: 'image', image: PNG_1X1, fit: 'cover' }
    expect(imageFillMode(base)).toBe('fill')

    const fit = applyImageFillMode(base, 'fit')
    expect(fit.fit).toBe('contain')
    expect(fit.tile).toBeUndefined()
    expect(fit.transform).toBeUndefined()
    expect(imageFillMode(fit)).toBe('fit')

    const tile = applyImageFillMode(fit, 'tile')
    expect(tile.tile?.mode).toBe('grid')
    expect(tile.transform).toBeUndefined()
    expect(imageFillMode(tile)).toBe('tile')

    const crop = applyImageFillMode(tile, 'crop')
    expect(crop.tile).toBeUndefined()
    expect(imageFillMode(crop, true)).toBe('crop')

    const fill = applyImageFillMode({ ...crop, transform: [2, 0, 0, 2, -0.5, -0.5] }, 'fill')
    expect(fill.fit).toBe('cover')
    expect(fill.transform).toBeUndefined()
    expect(fill.tile).toBeUndefined()
    expect(imageFillMode(fill)).toBe('fill')
    expect(imageFillMode({ ...base, fit: 'stretch' })).toBe('stretch')
  })

  test('#6138/#7464 image fill mode rejects single-axis crops while pure quarter turns and centered mirrors stay Fill/Fit', () => {
    const base: Paint = { ...paint('#ffffff'), kind: 'image', image: PNG_1X1, fit: 'cover' }
    const identity: Matrix = [1, 0, 0, 1, 0, 0]
    const flipH = flipImageTransform(identity, 200, 100, 'horizontal')
    const flipV = flipImageTransform(identity, 200, 100, 'vertical')
    expect(imageFillMode({ ...base, transform: flipH })).toBe('fill')
    expect(imageFillMode({ ...base, fit: 'contain', transform: flipH })).toBe('fit')
    expect(imageFillMode({ ...base, transform: flipV })).toBe('fill')
    // Center-scaled one axis only: a Fill/Fit placement with a single-axis crop,
    // not a pure rotation.
    const singleAxis: Matrix = [1, 0, 0, 2, 0, -0.5]
    expect(imageFillMode({ ...base, transform: singleAxis })).toBe('crop')
    expect(imageFillMode({ ...base, transform: [2, 0, 0, 1, -0.5, 0] })).toBe('crop')
    const fitBase = materializedImageTransform({ fit: 'contain' }, 400, 200, { width: 200, height: 200 })
    const rotatedFit = rotateImageTransform(fitBase, 400, 200, true, 'contain')
    expect(imageFillMode({ ...base, fit: 'contain', transform: rotatedFit })).toBe('fit')
    const unrotatedFit: Matrix = [0.5, 0, 0, 1, 0.25, 0]
    expect(imageFillMode({ ...base, fit: 'contain', transform: unrotatedFit })).toBe('fit')
    const rotatedFill = rotateImageTransform(identity, 100, 100, true)
    expect(imageFillMode({ ...base, transform: rotatedFill })).toBe('fill')
    expect(imageFillMode({ ...base, fit: 'contain', transform: rotatedFill })).toBe('fit')
    const halfTurn = rotateImageTransform(rotatedFill, 100, 100, true)
    expect(imageFillMode({ ...base, transform: halfTurn })).toBe('fill')
    expect(imageFillMode({ ...base, transform: rotateImageTransform(halfTurn, 100, 100, true) })).toBe('fill')
  })

  test('#6138/#7464 switching Fill ↔ Fit preserves quarter-turn/mirror orientation with recalculated scale and resets crop scales', () => {
    const base: Paint = { ...paint('#ffffff'), kind: 'image', image: PNG_1X1, fit: 'contain' }
    const identity: Matrix = [1, 0, 0, 1, 0, 0]
    const flipH = flipImageTransform(identity, 200, 120, 'horizontal')
    const flipV = flipImageTransform(identity, 200, 120, 'vertical')
    const rotated = rotateImageTransform(materializedImageTransform({ fit: 'cover' }, 200, 120, { width: 100, height: 100 }), 200, 120, true)
    const flippedRotated = flipImageTransform(rotated, 200, 120, 'horizontal')
    for (const transform of [flipH, flipV]) {
      const toFill = applyImageFillMode({ ...base, transform }, 'fill')
      expect(toFill.fit).toBe('cover')
      expect(toFill.transform).toEqual(transform)
      expect(toFill.transform).not.toBe(transform)
      expect(imageFillMode(toFill)).toBe('fill')
      const toFit = applyImageFillMode(toFill, 'fit')
      expect(toFit.fit).toBe('contain')
      expect(toFit.transform).toEqual(transform)
      expect(imageFillMode(toFit)).toBe('fit')
    }
    for (const transform of [rotated, flippedRotated]) {
      const toFill = applyImageFillMode({ ...base, transform }, 'fill')
      expect(toFill.fit).toBe('cover')
      expect(toFill.transform).toEqual(transform)
      expect(imageFillMode(toFill)).toBe('fill')
      const toFit = applyImageFillMode(toFill, 'fit')
      expect(toFit.fit).toBe('contain')
      expect(toFit.transform).toBeDefined()
      expect(imageFillMode(toFit)).toBe('fit')
      // Rescaled from 200x200 cover to 120x120 contain in a 200x120 frame.
      expect(Math.hypot(toFit.transform![0] * 200, toFit.transform![1] * 120)).toBeCloseTo(120, 6)
      expect(Math.hypot(toFit.transform![2] * 200, toFit.transform![3] * 120)).toBeCloseTo(120, 6)
      const backToFill = applyImageFillMode(toFit, 'fill')
      expect(backToFill.transform?.map(v => Number(v.toFixed(6)))).toEqual(transform.map(v => Number(v.toFixed(6))))
    }
    const unrotatedFit: Matrix = [0.5, 0, 0, 1, 0.25, 0]
    expect(applyImageFillMode({ ...base, transform: unrotatedFit }, 'fill').transform).toBeUndefined()
    const cropScale: Matrix = [2, 0, 0, 2, -0.5, -0.5]
    expect(applyImageFillMode({ ...base, transform: cropScale }, 'fill').transform).toBeUndefined()
    expect(applyImageFillMode({ ...base, transform: [1, 0, 0, 2, 0, -0.5] }, 'fit').transform).toBeUndefined()
  })

  test('live crop pans the image inside a fixed frame, commits once, and Esc restores the fill', () => {
    const { editor, rect } = makeEditor()
    const paintId = editor.state.doc.nodes[rect.id].fills[0].id
    const width = rect.width
    const height = rect.height
    const nudged = panImageTransform([1, 0, 0, 1, 0, 0], 40, 0, width, height)
    const replaced = panImageTransform([1, 0, 0, 1, 0, 0], 30, 12, width, height)
    expect(previewImageCrop(editor, rect.id, paintId, nudged)).toBe(true)
    expect(previewImageCrop(editor, rect.id, paintId, replaced)).toBe(true)
    const live = editor.state.doc.nodes[rect.id]
    expect(live.width).toBe(width)
    expect(live.height).toBe(height)
    expect(live.fills[0].transform?.[4]).toBeCloseTo(30 / width)
    expect(live.fills[0].transform?.[5]).toBeCloseTo(12 / height)
    expect(editor.canUndo).toBe(false)
    expect(commitImageCropEdit(editor)).toBe(true)
    expect(editor.canUndo).toBe(true)
    editor.undo()
    const restored = editor.state.doc.nodes[rect.id]
    expect(restored.fills[0].transform).toBeUndefined()
    expect(restored.width).toBe(width)
    expect(restored.height).toBe(height)

    expect(previewImageCrop(editor, rect.id, paintId, nudged)).toBe(true)
    cancelImageCropEdit(editor)
    expect(editor.state.doc.nodes[rect.id].fills[0].transform).toBeUndefined()
    expect(editor.canUndo).toBe(false)
  })

  test('7-slider image adjustments clamp [-100, 100] and remove identity object when reset to 0', () => {
    expect(IMAGE_ADJUST_FIELDS.map(f => f.key)).toEqual([
      'exposure', 'contrast', 'color', 'temperature', 'tint', 'highlights', 'shadows',
    ])
    const edited = updateImageAdjustField(undefined, 'color', 45)
    expect(edited?.color).toBeCloseTo(0.45)
    const clamped = updateImageAdjustField(edited, 'exposure', 250)
    expect(clamped?.exposure).toBe(1)
    const backZero = updateImageAdjustField(updateImageAdjustField(clamped, 'exposure', 0), 'color', 0)
    expect(backZero).toBeUndefined()
  })

  test('interactive crop box handles clamp strictly within node bounds', () => {
    const start = { x: 20, y: 10, width: 100, height: 80 }
    expect(resizeCropBounds(start, 'nw', -50, -50, 200, 120)).toEqual({ x: 0, y: 0, width: 120, height: 90 })
    expect(resizeCropBounds(start, 'se', 500, 500, 200, 120)).toEqual({ x: 20, y: 10, width: 180, height: 110 })
    expect(resizeCropBounds(start, 'e', -200, 0, 200, 120, 4)).toEqual({ x: 20, y: 10, width: 4, height: 80 })
    expect(resizeCropBounds(start, 'move', 200, -50, 200, 120)).toEqual({ x: 100, y: 0, width: 100, height: 80 })
  })

  test('image crop session rejects non-image or locked nodes and tracks valid image nodes', () => {
    const { editor, rect } = makeEditor()
    const paintId = editor.state.doc.nodes[rect.id].fills[0].id
    expect(requestImageCrop(editor, rect.id, 'missing-fill')).toBe(false)
    expect(imageCropSnapshot()).toBeNull()
    expect(requestImageCrop(editor, rect.id, paintId)).toBe(true)
    expect(imageCropSnapshot()).toMatchObject({ nodeId: rect.id, paintId })
    closeImageCrop()
    expect(imageCropSnapshot()).toBeNull()

    editor.update([rect.id], n => { n.locked = true }, 'lock')
    expect(requestImageCrop(editor, rect.id)).toBe(false)
  })

  test('an image fill on a vector network can enter crop mode', () => {
    const doc = blank('vector crop'), vector = node('vector', 0, 0, 200, 120)
    vector.network = { vertices: [{ id: 'v', x: 0, y: 0 }], edges: [], fillRule: 'evenodd' }
    vector.fills = [{ ...paint('#ffffff'), kind: 'image', image: PNG_1X1, fit: 'cover' }]
    doc.nodes[vector.id] = vector; doc.pages[0].children = [vector.id]
    const editor = new Editor(doc); editors.push(editor); editor.select([vector.id])
    expect(requestImageCrop(editor, vector.id, vector.fills[0].id)).toBe(true)
    cancelImageCropEdit(editor); closeImageCrop()
  })

  test('batch place-image queue places sequential images, supports drag rect and filling existing shape with undo', () => {
    const { editor } = makeEditor()
    const items = [
      { uri: PNG_1X1, width: 320, height: 240, name: 'hero.png' },
      { uri: PNG_1X1, width: 120, height: 80, name: 'card.png' },
      { uri: PNG_1X1, width: 64, height: 64, name: 'avatar.png' },
    ]
    expect(enqueuePlaceImages(editor, items)).toBe(true)
    expect(isPlaceQueueCurrent(editor, placeImageSnapshot())).toBe(true)
    expect(placeImageSnapshot().total).toBe(3)

    const first = consumeNextPlaceImage()!
    const id1 = placeImageAtPoint(editor, first, { x: 400, y: 300 })
    expect(id1).toBeTruthy()
    expect(editor.state.doc.nodes[id1!].name).toBe('hero')
    expect(editor.state.doc.nodes[id1!].width).toBe(320)
    expect(editor.state.doc.nodes[id1!].height).toBe(240)

    const second = consumeNextPlaceImage()!
    const id2 = placeImageInRect(editor, second, { x: 10, y: 10, width: 150, height: 90 })
    expect(id2).toBeTruthy()
    expect(editor.state.doc.nodes[id2!].width).toBe(150)
    expect(editor.state.doc.nodes[id2!].height).toBe(90)

    const third = consumeNextPlaceImage()!
    const targetShape = node('rectangle', 500, 500, 80, 80)
    editor.change('add shape', doc => { doc.nodes[targetShape.id] = targetShape; doc.pages[0].children.push(targetShape.id) })
    expect(canFillNodeWithPlacedImage(editor.state.doc.nodes[targetShape.id])).toBe(true)
    expect(fillNodeWithPlacedImage(editor, targetShape.id, third)).toBe(true)
    expect(editor.state.doc.nodes[targetShape.id].fills.some(f => f.kind === 'image' && f.image === PNG_1X1)).toBe(true)
    expect(placeImageSnapshot().items).toHaveLength(0)

    editor.undo()
    expect(editor.state.doc.nodes[targetShape.id].fills.some(f => f.kind === 'image')).toBe(false)
  })

  test('rejected placement keeps the current image and stale gestures cannot advance a replacement queue', () => {
    const { editor } = makeEditor()
    const item = { uri: PNG_1X1, width: 1, height: 1, name: 'image.png' }
    expect(enqueuePlaceImages(editor, [item])).toBe(true)
    const first = placeImageSnapshot()
    expect(commitNextPlaceImage(editor, first, () => false)).toBe(false)
    expect(placeImageSnapshot()).toBe(first)
    expect(enqueuePlaceImages(editor, [item, { ...item, width: 0 }])).toBe(false)
    expect(placeImageSnapshot()).toBe(first)
    expect(enqueuePlaceImages(editor, [{ ...item, name: 'replacement.png' }])).toBe(true)
    const replacement = placeImageSnapshot()
    expect(commitNextPlaceImage(editor, first, () => true)).toBe(false)
    expect(placeImageSnapshot()).toBe(replacement)
    clearPlaceImageQueue()
  })

  test('frames are containers, not fill targets: placing on a frame inserts a child in local coordinates', () => {
    const doc = blank('place-in-frame')
    const frame = node('frame', 100, 340, 300, 240)
    const boardFill = paint('#f8fafc')
    frame.fills = [{ ...boardFill }]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)
    editors.push(editor)
    const before = editor.state.doc
    expect(canFillNodeWithPlacedImage(editor.state.doc.nodes[frame.id])).toBe(false)

    const id = placeImageInRect(editor, { uri: PNG_1X1, width: 160, height: 80, name: 'badge-icon.png' }, { x: 250, y: 440, width: 100, height: 50 })
    expect(id).toBeTruthy()
    expect(editor.state.doc.pages[0].children).toEqual([frame.id])
    expect(allParents(editor.state.doc).get(id!)).toBe(frame.id)
    const placed = editor.state.doc.nodes[id!]
    expect(placed.transform[4]).toBeCloseTo(150, 6)
    expect(placed.transform[5]).toBeCloseTo(100, 6)
    expect(placed.name).toBe('badge-icon')
    expect(editor.state.doc.nodes[frame.id].fills).toEqual([{ ...boardFill }])

    const clicked = placeImageAtPoint(editor, { uri: PNG_1X1, width: 200, height: 100 }, { x: 280, y: 470 })
    expect(clicked).toBeTruthy()
    expect(allParents(editor.state.doc).get(clicked!)).toBe(frame.id)
    expect(editor.state.doc.nodes[clicked!].transform[4]).toBeCloseTo(80, 6)
    expect(editor.state.doc.nodes[clicked!].transform[5]).toBeCloseTo(80, 6)
    expect(editor.state.doc.nodes[frame.id].fills).toEqual([{ ...boardFill }])
    editor.undo(); editor.undo()
    expect(editor.state.doc).toEqual(before)
  })

  test('placing into a rotated or flipped frame keeps the image in frame-local axes', () => {
    const transforms: Array<[number, number, number, number, number, number]> = [
      [Math.SQRT1_2, Math.SQRT1_2, -Math.SQRT1_2, Math.SQRT1_2, 260, 40],
      [-1, 0, 0, 1, 520, 0],
    ]
    for (const transform of transforms) {
      const doc = blank('place-in-posed-frame')
      const frame = node('frame', 0, 0, 240, 160)
      frame.transform = [...transform]
      doc.nodes[frame.id] = frame
      doc.pages[0].children = [frame.id]
      const editor = new Editor(doc)
      editors.push(editor)
      const centre = { x: frame.transform[0] * 120 + frame.transform[2] * 80 + frame.transform[4],
        y: frame.transform[1] * 120 + frame.transform[3] * 80 + frame.transform[5] }
      const id = placeImageInRect(editor, { uri: PNG_1X1, width: 160, height: 80, name: 'posed.png' },
        { x: centre.x - 50, y: centre.y - 25, width: 100, height: 50 })!
      expect(id).toBeTruthy()
      expect(allParents(editor.state.doc).get(id)).toBe(frame.id)
      const placed = editor.state.doc.nodes[id]
      // No counter-rotation or mirror was baked into the child.
      expect(placed.transform[1]).toBe(0)
      expect(placed.transform[2]).toBe(0)
      expect(placed.transform[0] * placed.transform[3] - placed.transform[1] * placed.transform[2]).toBeGreaterThan(0)
      expect(placed.width).toBeCloseTo(100, 6)
      expect(placed.height).toBeCloseTo(50, 6)
      const world = worldMatrix(editor.state.doc, id)
      // The placed image still covers the world point the user dropped on.
      expect(world[0] * placed.width / 2 + world[2] * placed.height / 2 + world[4]).toBeCloseTo(centre.x, 6)
      expect(world[1] * placed.width / 2 + world[3] * placed.height / 2 + world[5]).toBeCloseTo(centre.y, 6)
      editor.undo()
      expect(editor.state.doc.nodes[frame.id].children).toEqual([])
    }
  })

  test('drag placement keeps the source aspect ratio and a modifier frees it', () => {
    const box = boxFromPoints({ x: 10, y: 10 }, { x: 110, y: 20 }, 2)
    expect(box.width / box.height).toBeCloseTo(2, 6)
    expect(box.width).toBeCloseTo(100, 6)
    expect(box.height).toBeCloseTo(50, 6)
    const upper = boxFromPoints({ x: 10, y: 10 }, { x: -90, y: -40 }, 2)
    expect(upper.x).toBeCloseTo(-90, 6)
    expect(upper.y).toBeCloseTo(-40, 6)
    expect(upper.width).toBeCloseTo(100, 6)
    expect(upper.height).toBeCloseTo(50, 6)
    expect(boxFromPoints({ x: 10, y: 10 }, { x: 110, y: 20 }, null)).toEqual({ x: 10, y: 10, width: 100, height: 10 })
  })
})


test('Esc cancel rolls back every committed crop rotation without polluting undo history', () => {
  const { editor, rect } = makeEditor()
  editor.update([rect.id], node => { node.name = 'Earlier rename' }, '重命名')
  const baseline = editor.state.doc
  const paintId = baseline.nodes[rect.id].fills[0].id
  expect(requestImageCrop(editor, rect.id, paintId)).toBe(true)
  const start = [1, 0, 0, 1, 0, 0] as Matrix
  const first = rotateImageTransform(start, rect.width, rect.height, true)
  expect(previewImageCrop(editor, rect.id, paintId, first)).toBe(true)
  expect(commitImageCropEdit(editor)).toBe(true)
  const second = rotateImageTransform(first, rect.width, rect.height, true)
  expect(previewImageCrop(editor, rect.id, paintId, second)).toBe(true)
  expect(commitImageCropEdit(editor)).toBe(true)
  expect(editor.state.doc.nodes[rect.id].fills[0].transform).toBeDefined()
  // An in-progress uncommitted drag after committed turns is also discarded.
  const third = rotateImageTransform(second, rect.width, rect.height, true)
  expect(previewImageCrop(editor, rect.id, paintId, third)).toBe(true)
  cancelImageCropSession(editor)
  const canceled = editor.state.doc.nodes[rect.id]
  expect(canceled.name).toBe('Earlier rename')
  expect(canceled.fills[0].transform).toBeUndefined()
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(editor.state.doc.nodes[rect.id].name).not.toBe('Earlier rename')
  expect(editor.state.doc.nodes[rect.id].fills[0].transform).toBeUndefined()
})

test('replacing an image fill preserves Fit/Tile/crop placement and all seven adjustments', () => {
  const original: Paint = {
    ...paint('#ffffff', 'image'),
    image: 'data:image/png;base64,old',
    fit: 'contain',
    transform: [1.2, 0.1, -0.1, 0.9, 0.2, 0.3],
    tile: { mode: 'grid', size: [12, 8], offset: [2, 3], scale: 1.5, rotation: 30 },
    adjust: { ...defaultImageAdjust(), exposure: 0.5, contrast: -0.2, color: 0.4, temperature: 0.3, tint: -0.1, highlights: 0.2, shadows: 0.25 },
    video: 'data:video/webm;base64,AAAA',
    videoSettings: { autoplay: true, muted: true },
  }
  const replaced = replaceImageFill(original, 'data:image/png;base64,new')
  expect(replaced.image).toBe('data:image/png;base64,new')
  expect(replaced.fit).toBe('contain')
  expect(replaced.transform).toEqual(original.transform)
  expect(replaced.tile).toEqual(original.tile)
  expect(replaced.adjust).toEqual(original.adjust)
  expect(replaced.video).toBeUndefined()
  expect(replaced.videoSettings).toBeUndefined()
})
