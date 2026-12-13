import { expect, test } from 'vitest'
import { expandedPixelSize, mirrorExpandPixels, type PixelImage } from './image-expand'

const source: PixelImage = {
  width: 2,
  height: 2,
  data: new Uint8ClampedArray([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 255, 255,
  ]),
}
const pixel = (image: PixelImage, x: number, y: number) =>
  [...image.data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)]

test('mirror expansion copies the source region 1:1 and reflects every added pixel', () => {
  const expanded = mirrorExpandPixels(source, 4, 4)
  expect(expanded.width).toBe(4)
  expect(expanded.height).toBe(4)
  // The centre 2×2 keeps the exact authored pixels.
  expect(pixel(expanded, 1, 1)).toEqual([255, 0, 0, 255])
  expect(pixel(expanded, 2, 1)).toEqual([0, 255, 0, 255])
  expect(pixel(expanded, 1, 2)).toEqual([0, 0, 255, 255])
  expect(pixel(expanded, 2, 2)).toEqual([255, 255, 255, 255])
  // Left/right and top/bottom padding mirror the nearest edge pixel.
  expect(pixel(expanded, 0, 1)).toEqual([255, 0, 0, 255])
  expect(pixel(expanded, 3, 1)).toEqual([0, 255, 0, 255])
  expect(pixel(expanded, 1, 0)).toEqual([255, 0, 0, 255])
  expect(pixel(expanded, 1, 3)).toEqual([0, 0, 255, 255])
})

test('the same-size case is a byte-exact copy rather than a resample', () => {
  const copy = mirrorExpandPixels(source, 2, 2)
  expect(copy.data).toEqual(source.data)
  expect(copy.data).not.toBe(source.data)
})

test('expanded pixel dimensions follow the node ratio and stay inside the working set', () => {
  const image: PixelImage = { width: 160, height: 100, data: new Uint8ClampedArray(160 * 100 * 4) }
  expect(expandedPixelSize(image, 160, 100, { width: 160, height: 160 })).toEqual({ width: 160, height: 160, capped: false })
  const wide = expandedPixelSize(image, 160, 100, { width: 400, height: 100 })
  expect(wide.width).toBe(400)
  expect(wide.height).toBe(100)
  const giant = expandedPixelSize({ width: 4000, height: 4000, data: new Uint8ClampedArray(16) }, 4000, 4000, { width: 16000, height: 4000 })
  expect(Math.max(giant.width, giant.height)).toBeLessThanOrEqual(8192)
  expect(giant.capped).toBe(true)
})
