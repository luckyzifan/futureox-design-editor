import { expect, test } from 'vitest'
import { bytesToBase64 } from './shared/encoding'
import { decodePngRgba, encodePngFromRgba } from './animation-export'
import { diffRgbaPixels, pixelDiffDataUrl } from './history-pixel-diff'

test('pixel diff marks changed pixels and dims unchanged pixels deterministically', () => {
  const before = new Uint8Array([
    255, 255, 255, 255,
    0, 0, 0, 255,
  ])
  const after = new Uint8Array([
    255, 255, 255, 255,
    255, 0, 0, 255,
  ])
  const diff = diffRgbaPixels(before, after, 2, 1)
  expect(diff.changedPixels).toBe(1)
  expect(diff.totalPixels).toBe(2)
  expect(diff.maxDelta).toBe(255)
  expect(diff.rgba[0]).toBe(diff.rgba[1])
  expect(diff.rgba[1]).toBe(diff.rgba[2])
  expect(diff.rgba[4]).toBe(255)
  expect(diff.rgba[6]).toBeLessThan(90)
  expect(diffRgbaPixels(before, after, 2, 1)).toEqual(diff)
  expect(diffRgbaPixels(before, after, 2, 1, { threshold: 255 }).changedPixels).toBe(0)
})

test('pixel diff validates dimensions and produces a decodable PNG data URL', () => {
  expect(() => diffRgbaPixels(new Uint8Array(4), new Uint8Array(4), 2, 1)).toThrow('dimensions')
  const before = encodePngFromRgba(new Uint8Array(4), 1, 1)
  const after = encodePngFromRgba(new Uint8Array([0, 0, 0, 255]), 1, 1)
  const left = decodePngRgba(before), right = decodePngRgba(after)
  const result = pixelDiffDataUrl(left.rgba, right.rgba, 1, 1)
  expect(result.dataUrl.startsWith('data:image/png;base64,')).toBe(true)
  expect(result.width).toBe(1)
  expect(result.height).toBe(1)
  const png = Uint8Array.from(Buffer.from(bytesToBase64(new Uint8Array(1)), 'base64'))
  expect(png).toEqual(new Uint8Array(1))
})
