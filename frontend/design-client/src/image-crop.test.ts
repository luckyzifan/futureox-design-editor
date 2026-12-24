import { describe, expect, test } from 'vitest'
import { apply, inverse } from './commands/affine'
import {
  cropImageNode,
  imageFrameSize,
  imagePixelMatrix,
  imageUvTransform,
  materializedImageTransform,
  panImageTransform,
  resizeImageTransform,
  rotateImageTransform,
  imageCursorMatrix,
} from './image-crop'
import type { Matrix } from './model'
import { rotatedResizeCursor } from './rotated-cursor'

const stretch = { fit: 'stretch' as const }

describe('image crop math (kernel ImageCoordinates convention)', () => {
  test('full-frame crop is the identity edit', () => {
    const node = { width: 200, height: 100, transform: [1, 0, 0, 1, 100, 50] as Matrix }
    const result = cropImageNode(node, stretch, { x: 0, y: 0, width: 200, height: 100 })
    expect(result.transform).toEqual(node.transform)
    expect(result.width).toBe(200)
    expect(result.height).toBe(100)
    expect(result.fillTransform).toEqual([1, 0, 0, 1, 0, 0])
  })

  test('stretch crop keeps every surviving pixel stationary', () => {
    const node = { width: 200, height: 100, transform: [1, 0, 0, 1, 100, 50] as Matrix }
    const rect = { x: 50, y: 25, width: 100, height: 50 }
    const result = cropImageNode(node, stretch, rect)
    expect(result.transform).toEqual([1, 0, 0, 1, 150, 75])
    // New local point p shows the same texel as old local point rect.origin + p.
    const inv = inverse(result.fillTransform)
    for (const p of [{ x: 0, y: 0 }, { x: 40, y: 20 }, { x: 100, y: 50 }]) {
      const uvNode = { x: p.x / result.width, y: p.y / result.height }
      const uvImage = apply(inv, uvNode)
      const oldLocal = { x: rect.x + p.x, y: rect.y + p.y }
      expect(uvImage.x).toBeCloseTo(oldLocal.x / node.width, 12)
      expect(uvImage.y).toBeCloseTo(oldLocal.y / node.height, 12)
    }
  })

  test('cover fit composes the implicit centered mapping into the crop', () => {
    // 100×100 image covering a 200×100 node: scale 2, vertically centered.
    const m = imageUvTransform({ fit: 'cover' }, 200, 100, { width: 100, height: 100 })
    expect(m).toEqual([1, 0, 0, 2, 0, -0.5])
    // The visible image window is uv y ∈ [0.25, 0.75].
    expect(apply(m, { x: 0, y: 0.25 })).toEqual({ x: 0, y: 0 })
    expect(apply(m, { x: 0, y: 0.75 })).toEqual({ x: 0, y: 1 })
    const node = { width: 200, height: 100, transform: [1, 0, 0, 1, 0, 0] as Matrix }
    const result = cropImageNode(node, { fit: 'cover' }, { x: 50, y: 25, width: 100, height: 50 }, { width: 100, height: 100 })
    const inv = inverse(result.fillTransform)
    // Cropped node's top-left texel is old local (50,25): image uv (0.25, 0.375).
    const uv = apply(inv, { x: 0, y: 0 })
    expect(uv.x).toBeCloseTo(0.25, 12)
    expect(uv.y).toBeCloseTo(0.375, 12)
  })

  test('Fit contain crop keeps exact pixel-space edge coefficients at 1x', () => {
    const node = { width: 66, height: 54, transform: [1, 0, 0, 1, 12, 14] as Matrix }
    const rect = { x: 7, y: 6, width: 35, height: 32 }
    const wide = cropImageNode(node, { fit: 'contain' }, rect, { width: 80, height: 40 })
    expect(wide.fillTransform[5]).toBe(0.140625)
    expect(wide.fillTransform[3]).toBe(1.03125)
    const tall = cropImageNode(node, { fit: 'contain' }, rect, { width: 40, height: 80 })
    expect(tall.fillTransform[4]).toBe(12.5 / 35)
    expect(tall.fillTransform[0]).toBe(27 / 35)
  })

  test('an authored paint transform composes instead of being replaced', () => {
    const fill = { fit: 'cover' as const, transform: [2, 0, 0, 2, 0.1, 0.2] as Matrix }
    expect(imageUvTransform(fill, 50, 50)).toEqual(fill.transform)
    const result = cropImageNode({ width: 100, height: 100, transform: [1, 0, 0, 1, 0, 0] }, fill, { x: 0, y: 0, width: 50, height: 100 })
    // inverse([0.5,0,0,1,0,0]) · transform = [2,0,0,1,0,0] · [2,0,0,2,0.1,0.2]
    expect(result.fillTransform).toEqual([4, 0, 0, 2, 0.2, 0.2])
  })

  test('cover placement extends outside a wide frame and pan moves only the image', () => {
    const transform = materializedImageTransform({ fit: 'cover' }, 200, 100, { width: 100, height: 100 })
    expect(transform).toEqual([1, 0, 0, 2, 0, -0.5])
    const pixels = imagePixelMatrix(transform, 200, 100)
    expect(pixels[5]).toBeCloseTo(-50)
    expect(imageFrameSize(transform, 200, 100)).toEqual({ width: 200, height: 200 })
    const panned = panImageTransform(transform, 0, 10, 200, 100)
    expect(panned[5]).toBeCloseTo(-0.4)
    expect(panned[0]).toBe(transform[0])
    expect(panned[3]).toBe(transform[3])
    expect(imagePixelMatrix(panned, 200, 100)[5]).toBeCloseTo(-40)
  })

  test('edge and corner drags keep the opposite side fixed and do not resize the frame', () => {
    const full: Matrix = [1, 0, 0, 1, 0, 0]
    const east = resizeImageTransform(full, 'e', 25, 0, 100, 100, false)
    expect(east[4]).toBeCloseTo(0)
    expect(east[0]).toBeCloseTo(1.25)
    const west = resizeImageTransform(full, 'w', -20, 0, 100, 100, false)
    expect(west[0]).toBeCloseTo(1.2)
    expect(west[4]).toBeCloseTo(-0.2)
    expect(west[4] + west[0]).toBeCloseTo(1)
    const north = resizeImageTransform(full, 'n', 0, -10, 100, 100, false)
    expect(north[3]).toBeCloseTo(1.1)
    expect(north[5]).toBeCloseTo(-0.1)
    expect(north[5] + north[3]).toBeCloseTo(1)
    const corner = resizeImageTransform(full, 'se', 10, 0, 100, 100, true)
    expect(corner[0]).toBeCloseTo(1.05)
    expect(corner[3]).toBeCloseTo(1.05)
    expect(corner[4]).toBeCloseTo(0)
    expect(corner[5]).toBeCloseTo(0)
    const free = resizeImageTransform(full, 'se', 20, -10, 100, 100, false)
    expect(free[0]).toBeCloseTo(1.2)
    expect(free[3]).toBeCloseTo(0.9)
  })

  test('crop outside the node is rejected', () => {
    const node = { width: 100, height: 100, transform: [1, 0, 0, 1, 0, 0] as Matrix }
    expect(() => cropImageNode(node, stretch, { x: -1, y: 0, width: 50, height: 50 })).toThrow()
    expect(() => cropImageNode(node, stretch, { x: 60, y: 0, width: 50, height: 50 })).toThrow()
    expect(() => cropImageNode(node, stretch, { x: 0, y: 0, width: 0, height: 50 })).toThrow()
    expect(() => imageUvTransform({ fit: 'cover' }, 100, 100)).toThrow()
  })
})


test('rotating a 16:9 Fill image in a 400x200 frame covers with uniform scale and restores after 4 turns', () => {
  const width = 400, height = 200
  const cover = materializedImageTransform({ fit: 'cover' }, width, height, { width: 1600, height: 900 })
  expect(imageFrameSize(cover, width, height)).toEqual({ width: 400, height: 225 })
  let transform = cover
  for (let turn = 1; turn <= 4; turn++) {
    transform = rotateImageTransform(transform, width, height, true)
    const size = imageFrameSize(transform, width, height)
    expect(size.width / size.height).toBeCloseTo(16 / 9, 8)
    const pixels = imagePixelMatrix(transform, width, height)
    const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => ({
      x: pixels[0] * u + pixels[2] * v + pixels[4],
      y: pixels[1] * u + pixels[3] * v + pixels[5],
    }))
    const spanX = Math.max(...corners.map(p => p.x)) - Math.min(...corners.map(p => p.x))
    const spanY = Math.max(...corners.map(p => p.y)) - Math.min(...corners.map(p => p.y))
    if (turn % 2 === 1) {
      expect(spanX).toBeCloseTo(400, 6)
      expect(spanY).toBeCloseTo(6400 / 9, 6)
    } else {
      expect(spanX).toBeCloseTo(400, 6)
      expect(spanY).toBeCloseTo(225, 6)
    }
  }
  const restored = imageFrameSize(transform, width, height)
  expect(restored.width).toBeCloseTo(400, 6)
  expect(restored.height).toBeCloseTo(225, 6)
})

test('#6138 rotating a Fit image keeps contain scale instead of forcing a 2x cover crop', () => {
  const width = 400, height = 200
  const contain = materializedImageTransform({ fit: 'contain' }, width, height, { width: 200, height: 200 })
  expect(imageFrameSize(contain, width, height)).toEqual({ width: 200, height: 200 })
  const cover = materializedImageTransform({ fit: 'cover' }, width, height, { width: 200, height: 200 })
  const coverTurn = rotateImageTransform(cover, width, height, true, 'cover')
  expect(imageFrameSize(coverTurn, width, height)).toEqual({ width: 400, height: 400 })
  for (const clockwise of [true, false]) {
    let rotated = contain
    for (let turn = 0; turn < 4; turn++) {
      rotated = rotateImageTransform(rotated, width, height, clockwise, 'contain')
      const size = imageFrameSize(rotated, width, height)
      expect(size.width).toBeCloseTo(200, 9)
      expect(size.height).toBeCloseTo(200, 9)
      const pixels = imagePixelMatrix(rotated, width, height)
      const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => ({
        x: pixels[0] * u + pixels[2] * v + pixels[4],
        y: pixels[1] * u + pixels[3] * v + pixels[5],
      }))
      expect(Math.min(...corners.map(point => point.x))).toBeCloseTo(100, 9)
      expect(Math.max(...corners.map(point => point.x))).toBeCloseTo(300, 9)
      expect(Math.min(...corners.map(point => point.y))).toBeCloseTo(0, 9)
      expect(Math.max(...corners.map(point => point.y))).toBeCloseTo(200, 9)
    }
    rotated.forEach((value, index) => expect(value).toBeCloseTo(contain[index], 9))
  }
})

test('crop handle cursors follow the rotated image placement, not only the node matrix', () => {
  const identity: Matrix = [1, 0, 0, 1, 0, 0]
  const rotated = rotateImageTransform(identity, 100, 100, true)
  const matrix = imageCursorMatrix(identity, rotated, 100, 100)
  expect(rotatedResizeCursor(1, 0, matrix)).toBe('ns-resize')
  expect(rotatedResizeCursor(0, 1, matrix)).toBe('ew-resize')
  expect(rotatedResizeCursor(1, 1, matrix)).toBe('nesw-resize')
})
