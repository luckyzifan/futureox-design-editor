import { readFile } from 'node:fs/promises'
import { beforeAll, expect, test } from 'vitest'
import { bytesToBase64 } from './shared/encoding'
import { decodePngRgba, encodePngFromRgba } from './animation-export'
import { serializeDocumentJson } from './document-compact-json'
import { diffRgbaPixels, pixelDiffDataUrl, renderHistoryPixelDiff } from './history-pixel-diff'
import { rememberInjectedKernelFont } from './kernel/kernel-resources'
import { blank, defaultTextStyle, node, paint } from './model'
import { prepareDocumentJson, takePreparedDocument } from './prepared-document'

beforeAll(async () => {
  rememberInjectedKernelFont(new Uint8Array(await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))))
})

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

test('history pixel diff renders default-font text snapshots and returns a PNG heatmap', async () => {
  const before = blank('历史 117')
  const frame = node('frame', 0, 0, 120, 60)
  frame.fills = [paint('#0f172a')]
  const label = node('text', 8, 8, 100, 24)
  label.text = 'Dashboard 117'
  label.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  label.fills = [paint('#ffffff')]
  const swatch = node('rectangle', 8, 36, 40, 16)
  swatch.fills = [paint('#e11d48')]
  frame.children = [label.id, swatch.id]
  before.nodes = { [frame.id]: frame, [label.id]: label, [swatch.id]: swatch }
  before.pages[0].children = [frame.id]
  const after = structuredClone(before)
  after.nodes[swatch.id].fills = [paint('#2563eb')]
  const takeSnapshot = (document: typeof before) =>
    takePreparedDocument(prepareDocumentJson(serializeDocumentJson(document)))!
  const beforeSnapshot = takeSnapshot(before)
  const afterSnapshot = takeSnapshot(after)
  const diff = await renderHistoryPixelDiff({
    before: beforeSnapshot,
    after: afterSnapshot,
    pageId: before.pages[0].id,
    bounds: { x: 0, y: 0, width: 120, height: 60 },
    scale: 1,
  })
  expect(diff.width).toBe(120)
  expect(diff.height).toBe(60)
  expect(diff.totalPixels).toBe(7200)
  expect(diff.changedPixels).toBeGreaterThan(0)
  expect(diff.maxDelta).toBeGreaterThan(0)
  expect(diff.dataUrl.startsWith('data:image/png;base64,')).toBe(true)
  const png = Uint8Array.from(Buffer.from(diff.dataUrl.slice('data:image/png;base64,'.length), 'base64'))
  const decoded = decodePngRgba(png)
  expect(decoded.width).toBe(120)
  expect(decoded.height).toBe(60)
})
