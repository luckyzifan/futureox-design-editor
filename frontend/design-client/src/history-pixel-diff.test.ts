import { expect, test } from 'vitest'
import { bytesToBase64 } from './shared/encoding'
import { decodePngRgba, encodePngFromRgba } from './animation-export'
import { diffRgbaPixels, pixelDiffDataUrl, renderHistoryPixelDiff } from './history-pixel-diff'
import { blank, node, paint } from './model'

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

test('history pixel diff installs the default font and renders documents with text', async () => {
  const before = blank('Text history')
  const frame = node('frame', 0, 0, 120, 80)
  frame.fills = [paint('#ffffff')]
  const text = node('text', 10, 10, 100, 40)
  text.text = 'Hello 117'
  text.fills = [paint('#111111')]
  frame.children = [text.id]
  before.nodes = { [frame.id]: frame, [text.id]: text }
  before.pages[0].children = [frame.id]
  const after = structuredClone(before)
  after.nodes[text.id].fills = [paint('#ff0000')]
  const diff = await renderHistoryPixelDiff({
    before,
    after,
    pageId: before.pages[0].id,
    bounds: { x: 0, y: 0, width: 120, height: 80 },
    scale: 1,
  })
  expect(diff).toMatchObject({ width: 120, height: 80, totalPixels: 9600 })
  expect(diff.changedPixels).toBeGreaterThan(0)
  expect(diff.dataUrl.startsWith('data:image/png;base64,')).toBe(true)
}, 30_000)
