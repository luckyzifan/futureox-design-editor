import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { activateDocumentFonts, kernelBounds, kernelFillWorld, kernelHitWorld, kernelTextInkBounds } from './kernel/picking'
import { captureImmutable } from './immutable-document'
import {
  hit_test_device_json,
  hit_test_fill_device_json,
} from './generated/design-kernel/design_kernel'
import { Editor } from './engine'
import { cornerPoint } from './cubic-corner-reference'
import { apply, SpatialIndex } from './geometry'
import { blank, defaultTextStyle, node, paint, stroke, type Matrix } from './model'

function smooth() {
  const n = node('rectangle', 0, 0, 4000, 4000)
  n.radii = [2000, 2000, 2000, 2000]
  n.smoothing = 1
  return n
}

test('point-local fill retains high zoom cubic interior and signed large device coordinates', () => {
  const n = JSON.stringify(smooth()),
    reference = cornerPoint(2000)
  for (const m of [
    [32, 0, 0, 32, 0.125, -0.375],
    [-32, 8, 15, 4, 3e9 + 0.125, -3e9 - 0.375],
    [32, 8, 15, 4, -3e9 - 0.125, 3e9 + 0.375],
  ] as Matrix[]) {
    const matrix = JSON.stringify(m)
    for (const offset of [-0.05, 0.05]) {
      const p = apply(m, reference.offset(offset))
      expect(hit_test_device_json(n, matrix, p.x, p.y, 5)).toBe(offset < 0)
      expect(hit_test_fill_device_json(n, matrix, p.x, p.y)).toBe(offset < 0)
    }
  }
})

test('nested smooth clips and shape masks keep their fill constraint after point and zoom changes', () => {
  const doc = blank(),
    frame = smooth(),
    group = node('group'),
    mask = smooth(),
    leaf = smooth()
  frame.kind = 'frame'
  frame.fills = []
  frame.clip = true
  mask.mask = true
  mask.locked = true
  leaf.radii = [0, 0, 0, 0]
  frame.children = [group.id]
  group.children = [mask.id, leaf.id]
  doc.pages[0].children = [frame.id]
  for (const n of [frame, group, mask, leaf]) doc.nodes[n.id] = n
  frame.transform = [-1, 0.25, 0.5, 1, 9999999.125, -9999999.125]
  const editor = new Editor(doc),
    index = new SpatialIndex(editor.entries())
  const reference = cornerPoint(2000)
  for (const zoom of [1, 32, 0.25, 32]) {
    editor.set({ view: { x: 0.125, y: -0.375, zoom } })
    for (const offset of [-1.5, 1.5, -1.5]) {
      const p = apply(frame.transform, reference.offset(offset))
      if (offset < 0) expect(editor.hit(p, true, index)).toBe(leaf.id)
      else expect(editor.hit(p, true, index)).not.toBe(leaf.id)
    }
  }
})

test('unfilled frames pass clicks through while rounded fill and clip geometry stay distinct', () => {
  const frame = smooth()
  frame.kind = 'frame'
  frame.fills = []
  const json = JSON.stringify(frame),
    matrix = JSON.stringify([32, 0, 0, 32, 0, 0])
  expect(hit_test_device_json(json, matrix, 1, 1, 5)).toBe(false)
  expect(hit_test_fill_device_json(json, matrix, 1, 1)).toBe(false)
  const filled = { ...frame, fills: [paint('#ffffff')] }
  const filledJson = JSON.stringify(filled)
  expect(hit_test_device_json(filledJson, matrix, 1, 1, 5)).toBe(false)
  expect(hit_test_device_json(filledJson, matrix, 64000, 64000, 5)).toBe(true)
  const smoothJson = JSON.stringify(smooth())
  expect(hit_test_device_json(smoothJson, matrix, 64000, -0.001, 5)).toBe(false)
  expect(hit_test_fill_device_json(smoothJson, matrix, 64000, -0.001)).toBe(false)
})

test('rebased device hits agree with JSON for stroke-only ink, fill and exterior misses', () => {
  const matrix: Matrix = [-1, 0.25, 0.5, 1, 3e9 + 0.125, -3e9 - 0.375]
  const zoom = 32
  const ink = node('rectangle', 0, 0, 80, 60)
  ink.strokes = [stroke()]
  const plain = node('rectangle', 0, 0, 80, 60)
  for (const [shape, x, expected] of [
    [ink, -0.05, [true, false]],
    [plain, -0.05, [false, false]],
    [plain, 40, [true, true]],
    [ink, -0.05, [true, false]],
  ] as const) {
    const p = apply(matrix, { x, y: 12 })
    const rebased = JSON.stringify([
      matrix[0] * zoom, matrix[1] * zoom, matrix[2] * zoom, matrix[3] * zoom,
      (matrix[4] - p.x) * zoom, (matrix[5] - p.y) * zoom,
    ])
    const json = JSON.stringify(shape)
    expect([
      hit_test_device_json(json, rebased, 0, 0, 5),
      hit_test_fill_device_json(json, rebased, 0, 0),
    ]).toEqual(expected)
    expect([kernelHitWorld(shape, p, matrix, zoom), kernelFillWorld(shape, p, matrix, zoom)]).toEqual(expected)
  }
})

function pathText() {
  const text = node('text', 0, 0, 300, 60)
  text.text = 'WWWiii'
  text.textStyle = { ...defaultTextStyle(), fontId: 'face' }
  text.textPath = {
    network: {
      fillRule: 'nonzero',
      vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 300, y: 45 }],
      edges: [{ id: 'ab', from: 'a', to: 'b' }],
    },
    offset: 0, normal: 0, reverse: false,
  }
  return text
}

test('text bounds use the active font generation even for a retained node outside the active page', () => {
  const document = blank()
  const data = readFileSync(new URL('../public/fonts/abeezee/ABeeZee-Regular.ttf', import.meta.url)).toString('base64')
  const custom = { ...document, fonts: { face: { family: 'ABeeZee', data } } }
  const text = captureImmutable(pathText())!
  const bounds = (n: typeof text) => [kernelBounds(n), kernelTextInkBounds(n)]
  try {
    activateDocumentFonts(custom)
    const first = bounds(text)
    activateDocumentFonts(document)
    const expected = bounds({ ...text })
    expect(expected).not.toEqual(first)
    expect(bounds(text)).toEqual(expected)
    activateDocumentFonts(custom)
    expect(bounds(text)).toEqual(first)
  } finally {
    activateDocumentFonts(document)
  }
})

test('in-place text edits cannot reuse earlier curve or ink bounds', () => {
  const text = pathText()
  const before = kernelBounds(text)
  const ink = kernelTextInkBounds(text)
  text.text = 'i'
  const fresh = { ...text }
  expect(kernelBounds(fresh)).not.toEqual(before)
  expect(kernelTextInkBounds(fresh)).not.toEqual(ink)
  expect(kernelBounds(text)).toEqual(kernelBounds(fresh))
  expect(kernelTextInkBounds(text)).toEqual(kernelTextInkBounds(fresh))
})
